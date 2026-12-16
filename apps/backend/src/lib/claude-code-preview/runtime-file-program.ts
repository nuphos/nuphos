// Fixed program shared by the cloud job and Desktop's local file stream.
// Request data is JSON, never interpolated into executable code or a shell.
// A file is printed as base64 in JSON, so this stays well inside the 1 MiB of output a runtime job may print.
export const RUNTIME_FILE_LIMIT = 750 * 1024
export const RUNTIME_FILE_OUTPUT_MAX = 1024 * 1024
export const RUNTIME_FILE_PROGRAM = String.raw`
const fs = await import('node:fs/promises');
const path = await import('node:path');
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
  const os = await import('node:os');
  // The conversation owner's own CLI home (apps/runtime/image/session-home.mjs),
  // where tools that write under ~ leave their output. Its dot-entries hold the
  // session's logins, so they stay out of reach.
  const homes = [];
  if (typeof input.sessionId === 'string') {
    if (input.sessionHomeEpoch !== undefined && (!Number.isSafeInteger(input.sessionHomeEpoch) || input.sessionHomeEpoch < 0)) throw Error('invalid_path');
    const hash = (await import('node:crypto')).createHash('sha256').update(input.sessionId).digest('hex');
    const id = input.sessionHomeEpoch ? hash + '.g-' + input.sessionHomeEpoch : hash;
    const home = path.join(os.homedir(), '.nuphos', 'session-homes', id);
    // Like the workspace, a home that is a link is refused rather than followed.
    const stat = await fs.lstat(home).catch(() => null);
    if (stat?.isDirectory()) homes.push(home, await fs.realpath(home));
  }
  const inHome = candidate => homes.some(dir => {
    const relative = within(dir, candidate);
    return relative !== null && !relative.split(path.sep).some(part => part.startsWith('.'));
  });
  // Antigravity writes artifacts under <agent-home>/.gemini/antigravity-cli/brain/<conv-id>/.
  // Allow read-only preview of non-dot files inside brain/<conv-id>/; OAuth tokens, DBs and
  // .system_generated logs sit outside or under dot-entries and stay refused.
  const walkDir = async (base, segments) => {
    let cur = base;
    for (const seg of segments) {
      cur = path.join(cur, seg);
      const stat = await fs.lstat(cur).catch(() => null);
      if (!stat?.isDirectory() || stat.isSymbolicLink()) return [];
    }
    const real = await fs.realpath(cur).catch(() => null);
    return real && real !== cur ? [cur, real] : [cur];
  };
  const brainRoots = [
    ...(await walkDir(os.homedir(), ['.gemini', 'antigravity-cli', 'brain'])),
    ...(path.basename(workspace) === 'workspace'
      ? await walkDir(path.dirname(workspace), ['antigravity-home', '.gemini', 'antigravity-cli', 'brain'])
      : []),
    ...(path.basename(root) === 'workspace' && root !== workspace
      ? await walkDir(path.dirname(root), ['antigravity-home', '.gemini', 'antigravity-cli', 'brain'])
      : []),
  ];
  const inBrain = candidate => input.action !== 'list' && input.action !== 'import' && brainRoots.some(dir => {
    const relative = within(dir, candidate);
    if (!relative) return false;
    const parts = relative.split(path.sep);
    return parts.length >= 2 && !parts.some(part => part.startsWith('.'));
  });
  // A value the secure input card saved: a cloud runtime keeps those under /tmp
  // (attachment-job.mjs), outside the workspace. Only a read that asks for one reaches
  // it. /tmp is a link on macOS, so the directory it resolves to counts as well.
  const tmp = ['/tmp', await fs.realpath('/tmp').catch(() => '/tmp')];
  const savedSecret = candidate => input.secret === true && input.action === 'read' && tmp.some(dir => /^nuphos-secret-[^\/\\]+[\/\\]\d+[\/\\][^\/\\]+$/.test(within(dir, candidate) ?? ''));
  // A Desktop's own attachment job keeps them in its workspace instead, beside the turn's attachments.
  const localSecret = candidate => /^\.nuphos-attachments[\/\\]nuphos-secret-[^\/\\]+[\/\\]\d+[\/\\][^\/\\]+$/.test(within(root, candidate) ?? '');
  const reserved = candidate => candidate.split(path.sep).some(part => /^nuphos-secret-/i.test(part));
  const inside = candidate => input.secret === true
    ? savedSecret(candidate) || (input.action === 'read' && localSecret(candidate))
    : !reserved(candidate) && (within(root, candidate) !== null || inHome(candidate) || inBrain(candidate));
  // Trust only the configured workspace and system temp directory as base aliases.
  if (input.secret === true) {
    const workspaceRelative = within(workspace, requested);
    if (workspaceRelative !== null) requested = path.join(root, workspaceRelative);
    else if (within(tmp[0], requested) !== null) requested = path.join(tmp[1], within(tmp[0], requested));
    if (!savedSecret(requested) && !(input.action === 'read' && localSecret(requested))) throw Error('forbidden_path');
  }
  if (!inside(requested)) throw Error('forbidden_path');
  if (input.action === 'import') {
    if (typeof input.sessionId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(input.sessionId)) throw Error('invalid_path');
    const relative = within(root, requested);
    if (!relative || !relative.split(path.sep).join('/').startsWith('imported/' + input.sessionId + '/') || relative.split(path.sep).some(p => !p || p === '.' || p === '..')) throw Error('forbidden_path');
    if (!Number.isSafeInteger(input.size) || input.size < 0 || input.size > 25 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(input.sha256)) throw Error('invalid_path');
    const crypto = await import('node:crypto');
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
  if (!inside(target)) throw Error('forbidden_path');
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
