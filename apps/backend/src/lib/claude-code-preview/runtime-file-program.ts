// Fixed program shared by the cloud job and Desktop's local file stream.
// Request data is JSON, never interpolated into executable code or a shell.
// A file is printed as base64 in JSON, so this stays well inside the 1 MiB of output a runtime job may print.
export const RUNTIME_FILE_LIMIT = 750 * 1024
export const RUNTIME_FILE_OUTPUT_MAX = 1024 * 1024
export const RUNTIME_FILE_PROGRAM = String.raw`
const fs = await import('node:fs/promises');
const path = await import('node:path');
const os = await import('node:os');
const crypto = await import('node:crypto');
const constants = (await import('node:fs')).constants;
const limit = ${RUNTIME_FILE_LIMIT};
let handle;
try {
  const input = process.argv[2]
    ? JSON.parse(await fs.readFile(path.join(process.argv[2], 'params.json'), 'utf8'))
    : JSON.parse(await new Promise((resolve, reject) => {
        let text = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', chunk => { text += chunk; if (text.length > 16384) reject(Error('invalid_path')); });
        process.stdin.on('end', () => resolve(text));
        process.stdin.on('error', reject);
      }));
  if (typeof input.path !== 'string' || input.path.length > 4096 || input.path.includes('\0')) throw Error('invalid_path');
  const workspace = input.workspace;
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) throw Error('invalid_path');
  // A saved secret lives outside the workspace, so a runtime with no such directory
  // (an agent host that is not the runtime image) can still have one read.
  const missing = input.secret === true && !(await fs.lstat(workspace).catch(() => null));
  if (!missing && (await fs.lstat(workspace)).isSymbolicLink()) throw Error('forbidden_path');
  // The agent runs in this workspace (openab ignores a per-conversation cwd),
  // so its paths are read here as-is.
  const root = missing ? workspace : await fs.realpath(workspace);
  // Accept both the adapter's virtual /workspace path and the real local path.
  const virtual = '/workspace';
  if (input.secret === true && (!path.isAbsolute(input.path) || input.path.split(/[\/\\]/).some(part => part === '.' || part === '..'))) throw Error('forbidden_path');
  let requested = input.path === virtual ? root : input.path.startsWith(virtual + '/') ? path.join(root, input.path.slice(virtual.length + 1)) : path.resolve(root, input.path);
  const within = (dir, candidate) => {
    const relative = path.relative(dir, candidate);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) ? relative : null;
  };
  const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
  const nonSymlinkDir = async dir => { const s = await fs.lstat(dir).catch(() => null); return s?.isDirectory() && !s.isSymbolicLink() ? dir : null; };
  const walkRealDir = async (base, segments) => {
    if (!(await nonSymlinkDir(base))) return [];
    let current = base;
    for (const seg of segments) { current = path.join(current, seg); if (!(await nonSymlinkDir(current))) return []; }
    const real = await fs.realpath(current).catch(() => null);
    return real && real !== current ? [current, real] : [current];
  };
  const dedupe = list => [...new Set(list)];
  // The conversation owner's own CLI home (apps/runtime/image/session-home.mjs) and
  // Antigravity artifact directory. Dot-entries hold logins and internal logs, so they stay out of reach.
  const userDirs = dedupe([...(path.basename(root) === 'workspace' ? [path.dirname(root)] : []), ...(path.basename(workspace) === 'workspace' ? [path.dirname(workspace)] : [])]);
  const homeBases = [os.homedir()];
  for (const dir of userDirs) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
      if (entry.isDirectory() && !entry.isSymbolicLink() && /^[a-z0-9-]+-home$/.test(entry.name)) homeBases.push(path.join(dir, entry.name));
  }
  const sessionHomeRoots = dedupe((await Promise.all(homeBases.map(b => walkRealDir(b, ['.nuphos', 'session-homes'])))).flat());
  const brainRoots = dedupe([
    ...(await walkRealDir(os.homedir(), ['.gemini', 'antigravity-cli', 'brain'])),
    ...(await Promise.all(userDirs.map(d => walkRealDir(d, ['antigravity-home', '.gemini', 'antigravity-cli', 'brain'])))).flat(),
  ]);
  const readOwnerMarker = async dir => {
    const file = path.join(dir, '.nuphos-session-id');
    const stat = await fs.lstat(file).catch(() => null);
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > 256) return null;
    const value = (await fs.readFile(file, 'utf8').catch(() => '')).trim();
    return /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
  };
  // Brain ownership comes solely from openab's own thread_map.json (outside the agent-writable brain tree).
  // An agent running as the same OS user can still edit it, so callers must keep access strictly owner-only.
  let threadMapCache;
  const readThreadMap = async () => {
    if (threadMapCache) return threadMapCache;
    threadMapCache = new Map();
    const candidates = dedupe([path.join(os.homedir(), '.openab', 'thread_map.json'), ...userDirs.map(d => path.join(d, 'openab-home-antigravity', '.openab', 'thread_map.json'))]);
    for (const file of candidates) {
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) continue;
      try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object') continue;
        for (const [key, agyId] of Object.entries(parsed)) {
          if (typeof agyId !== 'string' || !agyId) continue;
          const openabId = key.replace(/^acp:acp_/, 'sess_');
          if (!threadMapCache.has(agyId)) threadMapCache.set(agyId, openabId);
        }
      } catch {}
    }
    return threadMapCache;
  };
  if (input.sessionHomeEpoch !== undefined && (!Number.isSafeInteger(input.sessionHomeEpoch) || input.sessionHomeEpoch < 0)) throw Error('invalid_path');
  const sessionHash = typeof input.sessionId === 'string' ? sha256(input.sessionId) : null;
  const requestedEpoch = input.sessionHomeEpoch ?? 0;
  const sessionHomeDirPattern = /^([0-9a-f]{64})(?:\.g-([1-9][0-9]*))?(?:\.([0-9a-f]{64}))?$/;
  const matchSessionHome = async candidate => {
    for (const homesDir of sessionHomeRoots) {
      const relative = within(homesDir, candidate);
      if (!relative) continue;
      const parts = relative.split(path.sep);
      const match = sessionHomeDirPattern.exec(parts[0]);
      if (!match || parts.slice(1).some(part => part.startsWith('.'))) continue;
      const dirPath = path.join(homesDir, parts[0]);
      if (!(await nonSymlinkDir(dirPath))) continue;
      return { dirPath, hash: match[1], epoch: match[2] ? Number(match[2]) : 0, actor: match[3] ?? null, rest: parts.slice(1) };
    }
    return null;
  };
  const matchBrain = async candidate => {
    for (const brainRoot of brainRoots) {
      const relative = within(brainRoot, candidate);
      if (!relative) continue;
      const [convDir, ...rest] = relative.split(path.sep);
      if (!convDir || convDir.startsWith('.') || rest.length === 0 || rest.some(part => part.startsWith('.'))) continue;
      const convPath = path.join(brainRoot, convDir);
      if (!(await nonSymlinkDir(convPath))) continue;
      return { convDir, convPath };
    }
    return null;
  };
  const inOwnHome = async candidate => {
    if (!sessionHash) return false;
    const matched = await matchSessionHome(candidate);
    return matched !== null && matched.hash === sessionHash && matched.epoch === requestedEpoch && (matched.actor === null || matched.rest.length > 0);
  };
  const inOwnBrain = async candidate => {
    if (typeof input.openabSessionId !== 'string' || !input.openabSessionId || input.action === 'import' || input.secret === true) return false;
    const matched = await matchBrain(candidate);
    return matched !== null && (await readThreadMap()).get(matched.convDir) === input.openabSessionId;
  };
  // A value the secure input card saved: a cloud runtime keeps those under /tmp
  // (attachment-job.mjs), outside the workspace. Only a read that asks for one reaches
  // it. /tmp is a link on macOS, so the directory it resolves to counts as well.
  const tmp = ['/tmp', await fs.realpath('/tmp').catch(() => '/tmp')];
  const savedSecret = candidate => input.secret === true && input.action === 'read' && tmp.some(dir => /^nuphos-secret-[^\/\\]+[\/\\]\d+[\/\\][^\/\\]+$/.test(within(dir, candidate) ?? ''));
  // A Desktop's own attachment job keeps them in its workspace instead, beside the turn's attachments.
  const localSecret = candidate => /^\.nuphos-attachments[\/\\]nuphos-secret-[^\/\\]+[\/\\]\d+[\/\\][^\/\\]+$/.test(within(root, candidate) ?? '');
  const reserved = candidate => candidate.split(path.sep).some(part => /^nuphos-secret-/i.test(part));
  const allowWorkspace = input.allowWorkspace !== false;
  const inside = async candidate => input.secret === true
    ? savedSecret(candidate) || (input.action === 'read' && localSecret(candidate))
    : !reserved(candidate) && ((allowWorkspace && within(root, candidate) !== null) || await inOwnHome(candidate) || await inOwnBrain(candidate));
  const canIdentifyCrossConversation = input.secret !== true && input.identifyCrossConversation === true && input.action !== 'list' && input.action !== 'import';
  const identifyOwner = async candidate => {
    if (reserved(candidate)) return null;
    const homeMatch = await matchSessionHome(candidate);
    if (homeMatch && homeMatch.rest.length > 0) {
      const owner = await readOwnerMarker(homeMatch.dirPath);
      if (owner && sha256(owner) === homeMatch.hash) return { ownerSessionId: owner };
    }
    const brainMatched = await matchBrain(candidate);
    if (brainMatched) {
      const openab = (await readThreadMap()).get(brainMatched.convDir);
      if (openab) return { ownerOpenabSessionId: openab };
    }
    return null;
  };
  // Trust only the configured workspace and system temp directory as base aliases.
  if (input.secret === true) {
    const workspaceRelative = within(workspace, requested);
    if (workspaceRelative !== null) requested = path.join(root, workspaceRelative);
    else if (within(tmp[0], requested) !== null) requested = path.join(tmp[1], within(tmp[0], requested));
    if (!savedSecret(requested) && !(input.action === 'read' && localSecret(requested))) throw Error('forbidden_path');
  }
  if (!(await inside(requested))) {
    if (canIdentifyCrossConversation && !reserved(requested) && (await matchSessionHome(requested) || await matchBrain(requested))) {
      const identified = await identifyOwner(await fs.realpath(requested));
      if (identified) { process.stdout.write(JSON.stringify({ error: 'cross_conversation_owner', ...identified })); process.exit(0); }
    }
    throw Error('forbidden_path');
  }
  if (input.action === 'import') {
    if (typeof input.sessionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(input.sessionId)) throw Error('invalid_path');
    const relative = within(root, requested);
    if (!relative || !relative.split(path.sep).join('/').startsWith('imported/' + input.sessionId + '/') || relative.split(path.sep).some(p => !p || p === '.' || p === '..')) throw Error('forbidden_path');
    if (!Number.isSafeInteger(input.size) || input.size < 0 || input.size > 25 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(input.sha256)) throw Error('invalid_path');
    let bytes = Buffer.alloc(0);
    if (input.size > 0) {
      const url = new URL(input.url);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error('invalid_path');
      const response = await fetch(url, { signal: AbortSignal.timeout(90000), redirect: 'error' });
      if (!response.ok || !response.body) throw Error('file_import_failed');
      const reader = response.body.getReader(); const chunks = []; let size = 0;
      try {
        for (;;) {
          const part = await reader.read(); if (part.done) break;
          size += part.value.length; if (size > input.size) throw Error('file_import_failed');
          chunks.push(part.value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      bytes = Buffer.concat(chunks);
    }
    if (bytes.length !== input.size || crypto.createHash('sha256').update(bytes).digest('hex') !== input.sha256) throw Error('file_import_failed');
    let parent = root;
    for (const part of relative.split(path.sep).slice(0, -1)) {
      parent = path.join(parent, part);
      await fs.mkdir(parent, { mode: 448 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const stat = await fs.lstat(parent);
      if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(parent) !== parent) throw Error('forbidden_path');
    }
    const temporary = path.join(parent, '.nuphos-import-' + crypto.randomUUID());
    try {
      handle = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 384);
      await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = undefined;
      await fs.link(temporary, requested);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = await fs.lstat(requested);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== bytes.length) throw Error('forbidden_path');
      handle = await fs.open(requested, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const existing = await handle.readFile(); await handle.close(); handle = undefined;
      if (crypto.createHash('sha256').update(existing).digest('hex') !== input.sha256) throw Error('file_import_failed');
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
    process.stdout.write(JSON.stringify({ imported: true, size: bytes.length, sha256: input.sha256 }));
    process.exit(0);
  }
  const target = await fs.realpath(requested);
  if (!(await inside(target))) {
    if (canIdentifyCrossConversation) {
      const identified = await identifyOwner(target);
      if (identified) { process.stdout.write(JSON.stringify({ error: 'cross_conversation_owner', ...identified })); process.exit(0); }
    }
    throw Error('forbidden_path');
  }
  if (input.secret === true && target !== requested) throw Error('forbidden_path');
  const hidden = name => name.startsWith('.') && within(root, target) === null;
  if (input.action === 'list') {
    if (!(await fs.stat(target)).isDirectory()) throw Error('not_a_directory');
    const directory = await fs.opendir(target);
    const entries = [];
    let truncated = false;
    try {
      for await (const entry of directory) {
        if (reserved(entry.name) || entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()) || hidden(entry.name)) continue;
        if (entries.length === 500) { truncated = true; break; }
        entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' });
      }
    } finally { await directory.close().catch(() => {}); }
    entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
    process.stdout.write(JSON.stringify({ entries, truncated }));
  } else {
  handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  // Linux can validate the opened descriptor, including parent-directory swaps.
  if (process.platform === 'linux') {
    const opened = await fs.realpath('/proc/self/fd/' + handle.fd);
    if (opened !== target) throw Error('forbidden_path');
  }
  if (await fs.realpath(requested) !== target) throw Error('forbidden_path');
  const stat = await handle.stat();
  const current = await fs.stat(target);
  if (stat.dev !== current.dev || stat.ino !== current.ino) throw Error('forbidden_path');
  if (!stat.isFile()) throw Error('not_a_file');
  const name = path.basename(target);
  if (input.action === 'stat') {
    process.stdout.write(JSON.stringify({ name, size: stat.size }));
  } else if (input.action === 'upload') {
    // A file too large to preview goes to the transfer store's presigned URL
    // instead. The store admitted exactly input.size bytes, so no more than
    // that is ever read, even from a file still growing.
    if (!Number.isSafeInteger(input.size) || stat.size !== input.size) throw Error('file_changed');
    const data = Buffer.alloc(input.size + 1);
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await handle.read(data, length, data.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== input.size) throw Error('file_changed');
    const response = await fetch(input.url, { method: 'PUT', body: data.subarray(0, length) });
    if (!response.ok) throw Error('upload_failed');
    process.stdout.write(JSON.stringify({ name, size: length }));
  } else {
  if (stat.size > limit) throw Error('file_too_large');
  const buffer = Buffer.alloc(limit + 1);
  let size = 0;
  while (size <= limit) {
    const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
    if (!bytesRead) break;
    size += bytesRead;
  }
  if (size > limit) throw Error('file_too_large');
  process.stdout.write(JSON.stringify({ name, data: buffer.subarray(0, size).toString('base64'), size }));
  }
  }
} catch (error) {
  const code = error.code === 'ENOENT' ? 'file_not_found' : error.code === 'EACCES' || error.code === 'ELOOP' ? 'forbidden_path' : error.message;
  const allowed = ['invalid_path', 'forbidden_path', 'not_a_file', 'not_a_directory', 'file_too_large', 'file_not_found'];
  process.stdout.write(JSON.stringify({ error: allowed.includes(code) ? code : 'file_read_failed' }));
} finally { await handle?.close(); }
`
