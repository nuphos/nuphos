import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { nuphosSessionHomeEnv, nuphosSweepSessionHomes } from '../image/session-home.mjs'

const DAY = 24 * 60 * 60 * 1000
const sha = (value) => createHash('sha256').update(value).digest('hex')
const sweepable = process.platform === 'linux' || process.platform === 'darwin'

function runtime(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-home-sweep-'))
  t.after(() => {
    chmodTree(dir)
    rmSync(dir, { recursive: true, force: true })
  })
  // Reached through a symlink, as macOS's /var is, so working directories
  // (reported resolved) and HOME (as given) spell the root differently.
  mkdirSync(join(dir, 'real'))
  symlinkSync(join(dir, 'real'), join(dir, 'home'))
  const HOME = join(dir, 'home')
  return { HOME, PATH: process.env.PATH, root: join(HOME, '.nuphos', 'session-homes') }
}

function chmodTree(dir) {
  if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return
  chmodSync(dir, 0o700)
  for (const entry of readdirSync(dir, { withFileTypes: true }))
    if (entry.isDirectory()) chmodTree(join(dir, entry.name))
}

function put(file, text = 'fixture') {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

// Every entry of the tree last changed `days` ago, symlinks included.
function age(path, days) {
  const at = new Date(Date.now() - days * DAY)
  const stat = lstatSync(path)
  if (stat.isDirectory() && !stat.isSymbolicLink())
    for (const name of readdirSync(path)) age(join(path, name), days)
  lutimesSync(path, at, at)
}

function home(host, id, ...files) {
  const { HOME } = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: id }, host)
  for (const file of files) put(join(HOME, file))
  return HOME
}

function live(t, options) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    ...options,
  })
  t.after(() => child.kill('SIGKILL'))
  return new Promise((resolve) => child.once('spawn', resolve))
}

// First: a process sweeps at most once an hour, and this is the first home it opens.
test('opening a session starts a low-priority sweep that removes week-idle homes', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const stale = join(host.root, sha('stale'))
  put(join(stale, '.aws', 'config'))
  age(stale, 8)
  const current = home(host, 'current')
  for (let wait = 0; existsSync(stale) && wait < 100; wait++)
    await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(existsSync(stale), false)
  assert.equal(existsSync(current), true)
  assert.equal(existsSync(join(host.root, '.sweep')), true)
})

test('only idle, unused, real session homes directly under the root are removed', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const outside = join(host.HOME, '..', 'outside')
  put(join(outside, 'keep.txt'))
  const idle = home(host, 'idle', '.kube/config', 'go/pkg/mod/readonly/file.go')
  chmodSync(join(idle, 'go', 'pkg', 'mod', 'readonly'), 0o500)
  symlinkSync(outside, join(idle, 'link-to-outside'))
  const teammate = `${idle}.${sha('actor')}`
  put(join(teammate, '.gitconfig'))
  const recent = home(host, 'recent', '.gitconfig')
  const byHome = home(host, 'by-home')
  const byCwd = home(host, 'by-cwd', 'src/app/index.js')
  const changedInside = home(host, 'changed-inside', 'old.txt', 'new.txt')
  const leftover = join(host.root, `${sha('gone')}.reclaim-1700000000000-${sha('x').slice(0, 8)}`)
  put(join(leftover, 'file'))
  const unrelated = join(host.root, 'notes')
  put(join(unrelated, 'file'))
  const linked = join(host.root, sha('linked'))
  symlinkSync(outside, linked)
  for (const dir of [idle, teammate, byHome, byCwd, changedInside, leftover, unrelated, outside])
    age(dir, 8)
  lutimesSync(linked, new Date(Date.now() - 8 * DAY), new Date(Date.now() - 8 * DAY))
  age(join(recent, '.gitconfig'), 8) // The home itself was just opened.
  put(join(changedInside, 'new.txt'), 'edited today')
  await live(t, { env: { ...process.env, HOME: byHome } })
  await live(t, { cwd: join(byCwd, 'src', 'app') })

  const removed = await nuphosSweepSessionHomes(host.root, { pauseMs: 0 })

  assert.deepEqual(
    removed.sort(),
    [idle, teammate, leftover].map((dir) => dir.slice(host.root.length + 1)).sort(),
  )
  for (const dir of [idle, teammate, leftover]) assert.equal(existsSync(dir), false)
  for (const dir of [recent, byHome, byCwd, changedInside, unrelated])
    assert.equal(existsSync(dir), true, dir)
  assert.equal(lstatSync(linked).isSymbolicLink(), true)
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'fixture')
  assert.deepEqual(
    readdirSync(host.root).filter((name) => name.includes('.reclaim-')),
    [],
    'nothing is left set aside',
  )
})

test('a conversation woken after its home was swept gets a clean one that is kept', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const before = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'woken' }, host)
  put(before.KUBECONFIG, 'old login')
  age(before.HOME, 8)
  assert.deepEqual(await nuphosSweepSessionHomes(host.root, { pauseMs: 0 }), [sha('woken')])
  assert.equal(existsSync(before.HOME), false)

  const after = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'woken' }, host)
  assert.deepEqual(after, before)
  assert.equal(statSync(after.HOME).mode & 0o777, 0o700)
  assert.throws(() => readFileSync(after.KUBECONFIG), { code: 'ENOENT' })
  put(after.KUBECONFIG, 'new login')
  assert.equal(readFileSync(after.KUBECONFIG, 'utf8'), 'new login')
  assert.deepEqual(await nuphosSweepSessionHomes(host.root, { pauseMs: 0 }), [])
})

test('reopening an idle home renews it, so a resumed conversation keeps its logins', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const { HOME, KUBECONFIG } = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'resumed' }, host)
  put(KUBECONFIG, 'login')
  age(HOME, 8)
  nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'resumed' }, host)
  assert.deepEqual(await nuphosSweepSessionHomes(host.root, { pauseMs: 0 }), [])
  assert.equal(readFileSync(KUBECONFIG, 'utf8'), 'login')
})

test('a home holding a mount is kept whole, mounted data included', async (t) => {
  const probe = spawnSync('unshare', ['-rm', 'true'])
  if (process.platform !== 'linux' || probe.status !== 0)
    return t.skip('Needs an unprivileged mount namespace (unshare -rm)')
  const host = runtime(t)
  const idle = home(host, 'mounted', '.kube/config')
  mkdirSync(join(idle, 'share'))
  // In its own mount namespace, so the tmpfs disappears with the process.
  const script = `
    import { lutimesSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
    import { execFileSync } from 'node:child_process'
    import { nuphosSweepSessionHomes } from ${JSON.stringify(new URL('../image/session-home.mjs', import.meta.url).href)}
    const [idle, root] = process.argv.slice(1)
    execFileSync('mount', ['-t', 'tmpfs', 'tmpfs', idle + '/share'])
    writeFileSync(idle + '/share/data', 'outside the home')
    const old = new Date(Date.now() - 8 * 86400000)
    for (const at of ['/share/data', '/share', '/.kube/config', '/.kube', ''])
      lutimesSync(idle + at, old, old)
    const removed = await nuphosSweepSessionHomes(root, { pauseMs: 0 })
    console.log(JSON.stringify({ removed, data: existsSync(idle + '/share/data'),
      config: existsSync(idle + '/.kube/config'), names: readdirSync(root) }))
  `
  const run = spawnSync(
    'unshare',
    ['-rm', process.execPath, '--input-type=module', '-e', script, idle, host.root],
    { encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stderr)
  const result = JSON.parse(run.stdout)
  assert.deepEqual(result.removed, [])
  assert.equal(result.data, true)
  assert.equal(result.config, true, 'nothing in the home is removed')
  assert.equal(result.names.includes(sha('mounted')), true)
})

const CACHEDIR_TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n'

function project(host, id) {
  const dir = home(
    host,
    id,
    'repo/package-lock.json',
    'repo/node_modules/dep/index.js',
    'repo/src/unsaved.js',
    'repo/Cargo.toml',
    'repo/target/debug/app',
    'repo/vendored/package.json',
    'repo/vendored/node_modules/patched.js',
    '.cache/electron/electron.zip',
    '.cache/huggingface/token',
    '.config/gh/hosts.yml',
  )
  put(join(dir, 'repo/target/CACHEDIR.TAG'), CACHEDIR_TAG)
  return dir
}

const REBUILDABLE = ['repo/node_modules', 'repo/target', '.cache/electron']
const KEPT = [
  'repo/src/unsaved.js',
  'repo/vendored/node_modules/patched.js',
  '.cache/huggingface/token',
  '.config/gh/hosts.yml',
]

test('a full disk trims only what can be rebuilt from an idle home', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const idle = project(host, 'idle')
  age(idle, 1)
  await nuphosSweepSessionHomes(host.root, { diskFull: true, pauseMs: 0 })
  for (const path of REBUILDABLE) assert.equal(existsSync(join(idle, path)), false, path)
  for (const path of KEPT) assert.equal(existsSync(join(idle, path)), true, path)
  assert.deepEqual(
    readdirSync(host.root).filter((name) => name.includes('.trim-')),
    [],
  )
  // Trimming is not use: the week still runs from the last real change.
  for (const path of ['', 'repo', '.cache'])
    assert.ok(statSync(join(idle, path)).mtimeMs < Date.now() - DAY / 2, path)
})

test('nothing is trimmed with room on the disk, or from a home in use or just used', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const roomy = project(host, 'roomy')
  const busy = project(host, 'busy')
  const recent = project(host, 'recent')
  age(roomy, 1)
  age(busy, 1)
  await live(t, { env: { PATH: host.PATH, HOME: busy } })
  await nuphosSweepSessionHomes(host.root, { diskFull: false, pauseMs: 0 })
  assert.equal(existsSync(join(roomy, 'repo/node_modules')), true)
  age(roomy, 0)
  await nuphosSweepSessionHomes(host.root, { diskFull: true, pauseMs: 0 })
  for (const dir of [roomy, busy, recent])
    for (const path of REBUILDABLE) assert.equal(existsSync(join(dir, path)), true, path)
})

test('a full disk keeps directories a checkout tracks', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const idle = home(host, 'tracked', 'repo/yarn.lock', 'repo/node_modules/committed.js')
  const git = (...args) =>
    assert.equal(spawnSync('git', ['-C', join(idle, 'repo'), ...args]).status, 0)
  git('init', '-q')
  git('add', '-f', 'node_modules/committed.js')
  age(idle, 1)
  await nuphosSweepSessionHomes(host.root, { diskFull: true, pauseMs: 0 })
  assert.equal(existsSync(join(idle, 'repo/node_modules/committed.js')), true)
})

// Both carry the CACHEDIR.TAG that cargo's `target` does.
test('a full disk keeps Python environments, installed tools and checkouts', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const kept = [
    'proj/.venv/lib/site-packages/six.py',
    'proj/.venv/src/mylib/edit.py',
    '.local/share/uv/tools/pycowsay/bin/pycowsay',
    'tagged-repo/source.py',
    'crate/target/clone/.git/HEAD',
    'crate/target/clone/uncommitted.rs',
    '.bun/install/global/node_modules/cowsay/cli.js',
    '.config/yarn/global/node_modules/cowsay/cli.js',
  ]
  const manifests = ['.bun/install/global/bun.lock', '.config/yarn/global/yarn.lock']
  const idle = home(
    host,
    'environments',
    'crate/Cargo.toml',
    'tagged-repo/.git/HEAD',
    ...manifests,
    ...kept,
  )
  for (const dir of ['proj/.venv', '.local/share/uv/tools', 'tagged-repo', 'crate/target'])
    put(join(idle, dir, 'CACHEDIR.TAG'), CACHEDIR_TAG)
  age(idle, 1)
  await nuphosSweepSessionHomes(host.root, { diskFull: true, pauseMs: 0 })
  for (const path of kept) assert.equal(existsSync(join(idle, path)), true, path)
})

test('the next sweep finishes a trim that was cut short', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const busy = home(host, 'interrupted')
  const leftover = `${busy}.trim-1700000000000-${sha('x').slice(0, 8)}`
  put(join(leftover, 'dep', 'index.js'))
  await live(t, { env: { PATH: host.PATH, HOME: busy } })
  await nuphosSweepSessionHomes(host.root, { diskFull: false, pauseMs: 0 })
  assert.equal(existsSync(leftover), false)
  assert.equal(existsSync(busy), true)
})

// Restoring a Task raises its home's generation, and so its folder's name.
test('homes of a restored Task are trimmed and removed like any other', async (t) => {
  if (!sweepable) return t.skip('Homes are only swept on Linux and macOS')
  const host = runtime(t)
  const restored = (actor) =>
    nuphosSessionHomeEnv(
      {
        NUPHOS_SESSION_ID: 'restored',
        NUPHOS_SESSION_HOME_EPOCH: '1',
        NUPHOS_SESSION_ACTOR: actor,
      },
      host,
    ).HOME
  const homes = [restored(), restored('teammate')]
  for (const dir of homes) {
    put(join(dir, 'repo/package-lock.json'))
    put(join(dir, 'repo/node_modules/dep/index.js'))
    age(dir, 1)
  }
  await nuphosSweepSessionHomes(host.root, { diskFull: true, pauseMs: 0 })
  for (const dir of homes) assert.equal(existsSync(join(dir, 'repo/node_modules')), false, dir)
  for (const dir of homes) age(dir, 8)
  await nuphosSweepSessionHomes(host.root, { diskFull: false, pauseMs: 0 })
  for (const dir of homes) assert.equal(existsSync(dir), false, dir)
})
