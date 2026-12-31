// Removes the conversation's CLI homes that apps/runtime/image/session-home.mjs
// creates: <runtime HOME>/.nuphos/session-homes/<sha256(sessionId)> for the
// owner and <sha256(sessionId)>.<sha256(actor)> for each teammate, unless a
// process still runs with that HOME or inside it (a turn that just started, or
// a shell left running). The next session start recreates a home. An archived
// generation (an epoch is given) is one the Task has moved off for good, so the
// processes it left (a dev server, an agent's children) are ended instead.
// A fixed program: only the session id travels, as JSON, never into code or a
// shell. Desktop and the CLI bundle this file as every computer's own job.
const fs = await import('node:fs/promises')
const path = await import('node:path')
const os = await import('node:os')
const { createHash, randomUUID } = await import('node:crypto')
// As a panel runner, argv[2] is the run directory holding params.json. As a
// computer's own `session-homes` job, the session id arrives on stdin.
const { text } = await import('node:stream/consumers')
const { sessionId, epoch } = JSON.parse(
  process.argv[2]
    ? await fs.readFile(path.join(process.argv[2], 'params.json'), 'utf8')
    : await text(process.stdin),
)
if (typeof sessionId !== 'string' || !sessionId.trim()) process.exit(2)
if (epoch !== undefined && (!Number.isSafeInteger(epoch) || epoch < 0)) process.exit(2)
// Every generation up to this one (<hash>, <hash>.g-1 …), the owner's and each
// teammate's: the Task has moved off all of them, and a computer from before
// generations ran a restored Task's turns in the first one (#4473). A later
// generation is a restored Task's and stays.
const ours = new RegExp(
  '^(' +
    createHash('sha256').update(sessionId).digest('hex') +
    '(?:\\.g-([1-9][0-9]*))?(?:\\.[0-9a-f]{64})?)(\\.reclaim-([0-9]+)-.*)?$',
)
const homes = path.join(os.homedir(), '.nuphos', 'session-homes')
let unreadable, blocked
const done = (result) => {
  process.stdout.write(JSON.stringify({ result, unreadable, blocked }))
  process.exit(0)
}
// Only Linux (/proc) and macOS (ps, lsof) can tell a home is in use; elsewhere,
// Windows for one, every home is kept, and the backend retries quietly.
if (process.platform !== 'linux' && process.platform !== 'darwin') done('in_use')
// Processes of this user, each marked whether it is inside the runtime's tree:
// in the image, descendants of the topmost ancestor of this job that runs as the
// same user (tini); as a computer's own job, descendants of the gateway that
// launched it, since above it is the person's whole login session. The parent pid in /proc/<pid>/stat is readable for every
// process, so the tree is known even where environ is not. A session process
// can also sit outside it: an orphan adopted by a root pid 1 (Railway).
const userProcesses = async () => {
  const parent = new Map()
  for (const pid of await fs.readdir('/proc')) {
    const stat =
      /^\d+$/.test(pid) && (await fs.readFile('/proc/' + pid + '/stat', 'utf8').catch(() => ''))
    if (stat) parent.set(pid, stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
  }
  const sameUser = async (pid) =>
    (await fs.stat('/proc/' + pid).catch(() => null))?.uid === process.getuid()
  let root = String(process.pid)
  if (!process.argv[2]) root = String(process.ppid)
  else
    for (
      let pid = parent.get(root);
      pid && pid !== '0' && (await sameUser(pid));
      pid = parent.get(pid)
    )
      root = pid
  const descends = (pid) => {
    for (let at = pid; at && at !== '0'; at = parent.get(at)) if (at === root) return true
    return false
  }
  // This job and the processes that launched it (instabox exec's sshd-session on a
  // Box, whose environ is unreadable) run no session, so they never keep a home.
  const own = new Set()
  for (let at = String(process.pid); at && at !== '0'; at = parent.get(at)) own.add(at)
  const found = []
  for (const pid of parent.keys()) {
    if (!own.has(pid) && (await sameUser(pid))) found.push([pid, descends(pid)])
  }
  return found
}
// HOME is matched by the original path; a working directory follows the
// directory itself.
// macOS has no /proc: every process's environment from ps and its working directory
// from lsof, as the runtime's idle sweep (apps/runtime/image/session-home.mjs) reads
// them. A job runs with an empty environment, so both are named by path. Nothing
// listed keeps the home.
const darwinUsers = async (dir, byHome) => {
  const { execFile } = await import('node:child_process')
  const run = (command, args) =>
    new Promise((resolve) =>
      execFile(command, args, { maxBuffer: 64 << 20 }, (err, out) =>
        resolve(err && !out ? null : out),
      ),
    )
  const uid = String(process.getuid())
  const env = await run('/bin/ps', ['-E', '-ww', '-o', 'pid=,command=', '-U', uid])
  const cwd = await run('/usr/sbin/lsof', ['-a', '-u', uid, '-d', 'cwd', '-Fpn'])
  if (env === null || cwd === null) {
    unreadable = 'ps or lsof'
    return null
  }
  const dirs = [dir, await fs.realpath(dir).catch(() => dir)]
  const pids = new Set()
  for (const line of env.split('\n')) {
    const [, pid, rest] = /^\s*(\d+) (.*)$/.exec(line) ?? []
    if (pid && (' ' + rest + ' ').includes(' HOME=' + byHome + ' ')) pids.add(pid)
  }
  let pid
  for (const line of cwd.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1)
    const at = line.startsWith('n') && line.slice(1)
    if (at && dirs.some((d) => at === d || at.startsWith(d + '/'))) pids.add(pid)
  }
  pids.delete(String(process.pid))
  return [...pids]
}
// The processes that use a home, or null when one that might cannot be read.
const users = async (dir, byHome) => {
  if (process.platform === 'darwin') return darwinUsers(dir, byHome)
  const pids = []
  for (const [pid, inTree] of await userProcesses()) {
    // No working directory: the process has exited, possibly an unreaped
    // zombie whose environ is unreadable. An unreadable process in the
    // runtime's tree counts as a user, since keeping a home is always safe;
    // one outside it (a host's systemd --user) is not a session, and neither
    // is one that exits during the scan: its environ stops being readable
    // before its working directory does, and by then it is gone or flagged
    // PF_EXITING (0x4, the ninth field of /proc/<pid>/stat).
    const cwd = await fs
      .readlink('/proc/' + pid + '/cwd')
      .catch((err) => (err.code === 'ENOENT' || err.code === 'ESRCH' ? null : ''))
    if (cwd === null) continue
    const env = await fs.readFile('/proc/' + pid + '/environ', 'utf8').catch(() => null)
    if (env === null || cwd === '') {
      if (!inTree) continue
      const stat = await fs.readFile('/proc/' + pid + '/stat', 'utf8').catch(() => '')
      if (!stat || stat.slice(stat.lastIndexOf(')') + 2).split(' ')[6] & 4) continue
      const comm = await fs.readFile('/proc/' + pid + '/comm', 'utf8').catch(() => '?')
      unreadable = pid + ' ' + comm.trim()
      return null
    }
    if (env.split('\0').includes('HOME=' + byHome) || cwd === dir || cwd.startsWith(dir + '/'))
      pids.push(pid)
  }
  return pids
}
const inUse = async (dir, byHome) => (await users(dir, byHome))?.length !== 0
// An archived generation's processes are ended; one that cannot be read keeps it. That is any
// process in it, in the runtime's tree or not (a shell left there too): the directory is going.
// Pids are signalled right after the scan, and only this user's can be.
const endUsers = async (dir, byHome) => {
  const pids = await users(dir, byHome)
  for (const pid of pids ?? []) {
    try {
      process.kill(Number(pid), 'SIGKILL')
    } catch {}
  }
  if (pids?.length) await new Promise((resolve) => setTimeout(resolve, 200))
  return inUse(dir, byHome)
}
const names = await fs
  .readdir(homes)
  .catch((err) => (err.code === 'ENOENT' ? [] : Promise.reject(err)))
const matches = names
  .map((name) => ours.exec(name))
  .filter((match) => match && Number(match[2] ?? 0) <= (epoch ?? 0))
// Tools such as Go leave directories read-only, which keeps their files from being removed.
// Only this user's can be changed; links are not followed.
const makeWritable = async (dir) => {
  await fs.chmod(dir, 0o700).catch(() => {})
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
    if (entry.isDirectory()) await makeWritable(path.join(dir, entry.name))
}
// Every removal is tried; a failed one fails the job after the rest are done. What still
// is not permitted needs another user (files left by sudo): it is reported as blocked,
// and the home is not reclaimed.
let failure
const remove = async (dir) => {
  const rm = () => fs.rm(dir, { recursive: true, force: true })
  await rm()
    .catch(async () => {
      await makeWritable(dir)
      await rm()
    })
    .catch((err) => {
      if (err.code === 'EACCES' || err.code === 'EPERM') blocked ??= err.path
      else failure ??= err
    })
}
const reclaim = async (home) => {
  if (await (epoch === undefined ? inUse : endUsers)(home, home)) return 'in_use'
  // Set aside first: a session that starts now gets a fresh home, and one that
  // started during the scan is caught by the second scan and keeps this one.
  const aside = home + '.reclaim-' + Date.now() + '-' + randomUUID()
  // Gone since it was listed: another job took it and may not have removed it yet.
  const moved = await fs.rename(home, aside).then(
    () => true,
    (err) => (err.code === 'ENOENT' ? false : Promise.reject(err)),
  )
  if (!moved) return 'in_use'
  if (await inUse(aside, home)) {
    await fs.rename(aside, home).catch(() => {})
    return 'in_use'
  }
  await remove(aside)
  return 'removed'
}
const results = []
// Homes first, so a leftover that cannot be removed never keeps one.
for (const [name, , , leftover] of matches)
  if (!leftover) results.push(await reclaim(path.join(homes, name)))
// <home>.reclaim-<ms>-* is left by a killed or failed removal. One younger than any job may
// still be a running job's, so it waits; a removal that fails again fails this job.
for (const [name, home, , leftover, ms] of matches) {
  if (!leftover) continue
  const left = path.join(homes, name)
  const waits =
    !(Date.now() - Number(ms) > 10 * 60_000) || (await inUse(left, path.join(homes, home)))
  if (!waits) await remove(left)
  results.push(waits ? 'in_use' : 'removed')
}
if (failure) throw failure
// `in_use` is what every backend keeps queued, one that predates `blocked` included.
done(
  blocked || results.includes('in_use')
    ? 'in_use'
    : results.includes('removed')
      ? 'removed'
      : 'absent',
)
