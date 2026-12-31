// Puts a turn's attachments on the runtime's disk and prints their paths. A fixed
// program: only signed download references travel on job stdin, and image bytes never
// pass through ACP or a shell command. Desktop bundles this file for its local runtime.
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, lstat, rename, rm, utimes } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { extname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
// As a panel runner, argv[2] is the run directory holding params.json. As a Desktop
// local runtime's own `attachments` job, the file list arrives on stdin.
const localRoot = process.argv[2] === '--local-root' ? process.argv[3] : undefined
// Every failure is reported with its reason on stdout: the user can only fix what they can read.
let current
const reason = (error) => {
  if (deadline.signal.aborted) return 'the download did not finish within 110 seconds'
  if (error?.code === 'ENOSPC') return 'the computer is out of disk space'
  if (['EACCES', 'EPERM', 'EROFS', 'EMFILE'].includes(error?.code))
    return `the computer refused to save the file (${error.code})`
  if (error?.expected) return error.message
  return `the download could not be completed (${error?.cause?.code ?? error?.code ?? 'unknown error'})`
}
const report = (error) => {
  process.stdout.write(
    JSON.stringify({ error: reason(error), ...(current ? { file: current } : {}) }),
  )
  process.exitCode = 1
}
// Not AbortSignal.timeout(): it does not stop a body that stalls mid-download, so the
// job ran until its host killed it, with no reason. Ends before the 120s job limit.
const deadline = new AbortController()
setTimeout(() => deadline.abort(), 110_000).unref()
process.on('uncaughtException', report)
const expected = (message) => Object.assign(new Error(message), { expected: true })
// Trying again cannot help with what this computer refused, or with an answer we reject.
const lasting = (error) =>
  error.expected ? !error.transient : ['ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(error.code)
const save = async (file, path) => {
  const response = await fetch(file.url, {
    signal: deadline.signal,
    redirect: 'error',
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw Object.assign(expected(`the download link answered HTTP ${response.status}`), {
      transient: [502, 503, 504].includes(response.status),
    })
  }
  let size = 0
  await pipeline(
    Readable.fromWeb(response.body),
    new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length
        done(
          size > file.size
            ? expected(`the file is larger than the ${file.size} bytes it was uploaded with`)
            : null,
          chunk,
        )
      },
    }),
    // 'w', not 'wx': a retry overwrites what a broken attempt left in this new folder.
    createWriteStream(path, { mode: 0o600 }),
    { signal: deadline.signal },
  )
  if (size !== file.size) throw expected(`only ${size} of ${file.size} bytes arrived`)
}
const { files, secret } = JSON.parse(
  process.argv[2] && !localRoot
    ? await readFile(join(process.argv[2], 'params.json'), 'utf8')
    : await text(process.stdin),
)
// Not tmpdir(): a runtime job's TMPDIR is removed when the job exits, before the agent reads it.
const root = localRoot ?? '/tmp'
if (localRoot) {
  const workspace = await lstat(join(root, '..'))
  if (!workspace.isDirectory() || workspace.isSymbolicLink())
    throw expected('the conversation workspace is not a plain folder')
  await mkdir(root, { mode: 0o700 }).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
  const info = await lstat(root)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw expected('the attachment folder is a link, not a plain folder')
} else await mkdir(root, { recursive: true, mode: 0o700 })
// Reclaim expired batches on each request. A shared cloud /tmp holds other
// conversations' attachments, so there only expired secrets are swept.
const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
for (const entry of await readdir(root, { withFileTypes: true })) {
  const expirable =
    entry.name.startsWith('nuphos-secret-') ||
    (localRoot && entry.name.startsWith('nuphos-attachments-'))
  if (!entry.isDirectory() || !expirable) continue
  const path = join(root, entry.name)
  const info = await lstat(path).catch(() => undefined)
  if (info?.isDirectory() && info.mtimeMs < cutoff)
    await rm(path, { recursive: true, force: true }).catch(() => {})
}
const prefix = secret === true ? 'nuphos-secret-' : 'nuphos-attachments-'
const digest = async (path) => {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}
// The same file must get the same path every time: a retried message is matched against the
// one already in the agent's history. Only the URL's signature changes between tries. An
// existing folder is never removed, because the agent may be using or have edited it.
// Secrets and inline files keep their own folder.
const publish = async ({ dir, path }, { url, name, size }) => {
  if (secret === true || url.startsWith('data:')) return path
  const identity = JSON.stringify([new URL(url).pathname, name, size])
  const stable = join(
    root,
    'nuphos-attachments-' + createHash('sha256').update(identity).digest('hex').slice(0, 32),
  )
  const published = stable + path.slice(dir.length)
  try {
    await rename(dir, stable)
    return published
  } catch {
    // Taken. Reuse it only if it is ours and still holds exactly this file.
    try {
      const folder = await lstat(stable)
      const mine = folder.uid === (process.getuid?.() ?? folder.uid)
      if (!folder.isDirectory() || !mine || !(await lstat(published)).isFile()) return path
      if ((await digest(published)) !== (await digest(path))) return path
      // In use again, so its week starts over.
      await utimes(stable, new Date(), new Date())
    } catch {
      return path
    }
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return published
  }
}
const downloads = []
try {
  for (const file of files) {
    current = file.name
    // A folder per file, so a file's path does not depend on what else came with it.
    const dir = await mkdtemp(join(root, prefix))
    const download = { dir }
    downloads.push(download)
    const folder = join(dir, '0')
    await mkdir(folder, { mode: 0o700 })
    let name = file.name
      .split(/[\\/]/)
      .pop()
      .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
      .replace(/[ .]+$/g, '')
    // Bound both UTF-8 bytes (POSIX) and UTF-16 code units (Windows).
    const extension = extname(name)
    const suffix =
      extension.length <= 32 && Buffer.byteLength(extension, 'utf8') <= 40 ? extension : ''
    let stem = suffix ? name.slice(0, -suffix.length) : name
    stem = Array.from(stem)
      .slice(0, 180 - suffix.length)
      .join('')
    while (Buffer.byteLength(stem + suffix, 'utf8') > 200)
      stem = Array.from(stem).slice(0, -1).join('')
    name = stem + suffix
    name = name.replace(/[ .]+$/g, '')
    if (
      /^(con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(
        name.split('.')[0].replace(/ +$/g, ''),
      )
    )
      name = `_${name}`
    const path = join(folder, !name || name === '.' || name === '..' ? 'attachment' : name)
    // A gateway error or a dropped connection usually passes. The waits add up to 31
    // seconds, enough for a storage server to restart and still inside the deadline.
    for (let attempt = 0; ; attempt++) {
      try {
        await save(file, path)
        break
      } catch (error) {
        if (attempt === 5 || lasting(error)) throw error
        await sleep(1000 * 2 ** attempt, undefined, { signal: deadline.signal })
      }
    }
    download.path = path
  }
  const paths = []
  for (const [index, download] of downloads.entries())
    paths.push(await publish(download, files[index]))
  process.stdout.write(JSON.stringify({ paths }))
} catch (error) {
  for (const { dir } of downloads) await rm(dir, { recursive: true, force: true })
  report(error)
}
