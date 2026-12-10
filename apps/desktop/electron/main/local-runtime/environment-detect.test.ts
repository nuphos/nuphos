import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'

import { EnvironmentDetector } from './environment-detect.ts'
import { probeDevTools } from './environment-devtools.ts'
import {
  debugsOn,
  detectedAppKey,
  detectedKey,
  parseLsofCwd,
  parseLsofListeners,
  parseProcNetTCP,
  parsePsArgs,
} from './environment-parse.ts'
import { EnvironmentError } from './environment-types.ts'

import type { Listener, ProcessInfo } from './environment-parse.ts'
import type { LocalEnvironment } from './environment-types.ts'
import type { AddressInfo } from 'node:net'

const ROOT = '/ws/task-a'
const electronBundle = `${ROOT}/workdir/node_modules/electron/dist/Electron.app`

const resolveTask = (cwd: string) =>
  cwd.startsWith(`${ROOT}/`) ? { sessionId: 'task-a', rootDir: ROOT } : undefined

const declaredOwner = (pid: number) => (pid === 13 ? '' : 'config:abc')

const isGone = (error: unknown) => error instanceof EnvironmentError && error.code === 'gone'
const isUnknown = (error: unknown) => error instanceof EnvironmentError && error.code === 'unknown'

type ScanState = {
  listeners: Listener[]
  procs: Map<number, ProcessInfo>
  devtools: (port: number) => boolean
}

function scan(state: ScanState, devtools: (port: number) => boolean = () => false) {
  const counts = { inspected: 0, probes: 0 }
  const probed = new Map<number, number>()

  state.devtools = devtools
  const detector = new EnvironmentDetector({
    ignore: ['Claude'],
    list: async () => state.listeners,
    inspect: async (pids) => {
      counts.inspected += 1
      const out = new Map<number, ProcessInfo>()

      for (const pid of pids) {
        const proc = state.procs.get(pid)

        if (proc) out.set(pid, proc)
      }

      return out
    },
    isDevTools: async (port) => {
      counts.probes += 1
      probed.set(port, (probed.get(port) ?? 0) + 1)

      return state.devtools(port)
    },
  })

  return { detector, counts, probed }
}

function byKind(envs: LocalEnvironment[], kind: LocalEnvironment['kind']): LocalEnvironment {
  const found = envs.find((env) => env.kind === kind)

  assert.ok(found)

  return found
}

test('lsof and proc listings keep one row per listening port', () => {
  const listeners = parseLsofListeners(
    'p4210\ncnode\nf23\nn*:5173\nf24\nn[::1]:5173\np4300\ncpostgres\nf5\nn127.0.0.1:5432\np99\ncweird\nf1\nnlocalhost:http\n',
  )

  assert.deepEqual(listeners, [
    { pid: 4210, port: 5173, command: 'node', cwd: '' },
    { pid: 4300, port: 5432, command: 'postgres', cwd: '' },
  ])
  const cwds = parseLsofCwd('p4210\nfcwd\nn/Users/me/app\np4300\nfcwd\nn/\n')

  assert.equal(cwds.get(4210), '/Users/me/app')
  assert.equal(cwds.get(4300), '/')
  const inodes = new Map<string, number>()

  parseProcNetTCP(
    `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 31337 1 0000000000000000 100 0 0 10 0
   1: 0100007F:A028 0100007F:1435 01 00000000:00000000 00:00000000 00000000  1000        0 31338 1 0000000000000000 20 4 30 10 -1
`,
    inodes,
  )
  assert.equal(inodes.size, 1)
  assert.equal(inodes.get('31337'), 5173)
})

test('a server in a conversation folder is reported on the second sighting', async () => {
  const state: ScanState = {
    listeners: [
      { pid: 1, port: 5173, command: 'node', cwd: `${ROOT}/workdir/app` },
      { pid: 1, port: 5173, command: 'node', cwd: `${ROOT}/workdir/app` },
      { pid: 2, port: 9000, command: 'claude', cwd: `${ROOT}/workdir` },
      { pid: 3, port: 3000, command: 'node', cwd: '/Users/me/own-project' },
    ],
    procs: new Map(),
    devtools: () => false,
  }
  const { detector } = scan(state)
  const first = await detector.detect(resolveTask)

  assert.deepEqual(first, [])
  const second = await detector.detect(resolveTask)

  assert.equal(second.length, 1)
  const env = second[0]

  assert.ok(env)
  assert.equal(env.source, 'detected')
  assert.equal(env.kind, 'server')
  assert.equal(env.sessionId, 'task-a')
  assert.equal(env.url, 'http://localhost:5173')
  assert.equal(env.name, 'node')
  assert.equal(env.state, 'running')
  assert.equal(env.key.includes('/ws/'), false)
  assert.equal(env.key, detectedKey(ROOT, 5173))
  state.listeners = []
  assert.deepEqual(await detector.detect(resolveTask), [])
})

test('a declared environment keeps its app and leaves out its own servers', async () => {
  const state: ScanState = {
    listeners: [
      { pid: 10, port: 9724, command: 'Electron', cwd: `${ROOT}/workdir/apps/desktop` },
      { pid: 11, port: 5173, command: 'node', cwd: `${ROOT}/workdir/apps/desktop` },
      { pid: 12, port: 8080, command: 'server', cwd: `${ROOT}/workdir/server` },
      { pid: 13, port: 6006, command: 'node', cwd: `${ROOT}/workdir` },
    ],
    procs: new Map([
      [
        10,
        {
          args: `${electronBundle}/Contents/MacOS/Electron . --remote-debugging-port=9724`,
          app: 'Desk Canary',
          bundle: electronBundle,
          unsettled: false,
        },
      ],
    ]),
    devtools: () => false,
  }
  const { detector } = scan(state)

  await detector.detect(resolveTask, declaredOwner)
  const envs = await detector.detect(resolveTask, declaredOwner)

  assert.equal(envs.length, 2)
  const app = byKind(envs, 'app')
  const other = byKind(envs, 'server')

  assert.equal(app.key, 'config:abc')
  assert.equal(app.source, 'config')
  assert.equal(app.pid, 10)
  assert.equal(app.bundle, electronBundle)
  assert.equal(other.source, 'detected')
  assert.equal(other.port, 6006)
})

test('a desktop app is reported instead of its debug port', async () => {
  const appProc = (port: number): ProcessInfo => ({
    args: `${electronBundle}/Contents/MacOS/Electron . --remote-debugging-port=${String(port)}`,
    app: 'Desk Canary',
    bundle: electronBundle,
    unsettled: false,
  })
  const state: ScanState = {
    listeners: [
      { pid: 10, port: 9724, command: 'Electron', cwd: `${ROOT}/workdir/apps/desktop` },
      { pid: 11, port: 5173, command: 'node', cwd: `${ROOT}/workdir/apps/desktop` },
    ],
    procs: new Map([
      [10, appProc(9724)],
      [
        11,
        { args: 'node node_modules/.bin/electron-vite dev', app: '', bundle: '', unsettled: false },
      ],
    ]),
    devtools: () => false,
  }
  const { detector, counts } = scan(state)

  await detector.detect(resolveTask)
  const envs = await detector.detect(resolveTask)

  assert.equal(envs.length, 2)
  const app = byKind(envs, 'app')
  const vite = byKind(envs, 'server')

  assert.equal(app.name, 'Desk Canary')
  assert.equal(app.url, '')
  assert.equal(app.port, 0)
  assert.equal(app.detail, 'Remote debugging on localhost:9724')
  assert.equal(app.pid, 10)
  assert.equal(app.bundle, electronBundle)
  const described = state.procs.get(10)

  assert.ok(described)
  assert.equal(app.key.includes('/ws/'), false)
  assert.equal(app.key, detectedAppKey(ROOT, described))
  assert.equal(vite.url, 'http://localhost:5173')
  assert.equal(vite.name, 'node')
  assert.equal(counts.probes, 0)

  state.listeners[0] = {
    pid: 20,
    port: 9800,
    command: 'Electron',
    cwd: `${ROOT}/workdir/apps/desktop`,
  }
  state.procs.set(20, {
    args: `${electronBundle}/Contents/MacOS/Electron . --remote-debugging-port 9800`,
    app: 'Desk Canary',
    bundle: electronBundle,
    unsettled: false,
  })
  const restarted = byKind(await detector.detect(resolveTask), 'app')

  assert.equal(restarted.key, app.key)
  assert.equal(restarted.pid, 20)
  assert.equal(restarted.detail, 'Remote debugging on localhost:9800')
})

test('a debug port the app opened itself is not offered as a page', async () => {
  const state: ScanState = {
    listeners: [
      { pid: 10, port: 9222, command: 'Electron', cwd: `${ROOT}/workdir` },
      { pid: 10, port: 3000, command: 'Electron', cwd: `${ROOT}/workdir` },
    ],
    procs: new Map([
      [
        10,
        {
          args: `${electronBundle}/Contents/MacOS/Electron .`,
          app: 'My App',
          bundle: electronBundle,
          unsettled: false,
        },
      ],
    ]),
    devtools: () => false,
  }
  const { detector, probed } = scan(state, (port) => port === 9222)

  await detector.detect(resolveTask)
  const envs = await detector.detect(resolveTask)

  assert.equal(envs.length, 2)
  assert.equal(byKind(envs, 'app').name, 'My App')
  assert.equal(byKind(envs, 'app').detail, 'Remote debugging on localhost:9222')
  assert.equal(byKind(envs, 'server').url, 'http://localhost:3000')
  assert.equal(probed.get(9222), 1)
})

test('an app that was still starting is reported once it has a window', async () => {
  const args = `${electronBundle}/Contents/MacOS/Electron . --remote-debugging-port=9724`
  const state: ScanState = {
    listeners: [{ pid: 10, port: 9724, command: 'Electron', cwd: `${ROOT}/workdir` }],
    procs: new Map([[10, { args, app: '', bundle: '', unsettled: true }]]),
    devtools: () => false,
  }
  const { detector } = scan(state)

  await detector.detect(resolveTask)
  assert.deepEqual(await detector.detect(resolveTask), [])
  state.procs.set(10, { args, app: 'My App', bundle: electronBundle, unsettled: false })
  let envs: LocalEnvironment[] = []

  for (let i = 0; i < 2; i += 1) envs = await detector.detect(resolveTask)
  assert.equal(envs.length, 1)
  assert.equal(envs[0]?.kind, 'app')
  assert.equal(envs[0]?.name, 'My App')
  assert.equal(envs[0]?.pid, 10)
  assert.deepEqual(detector.rechecks(), { processes: 0, ports: 0 })
})

test('a debug port that was not serving yet is withdrawn once it answers', async () => {
  const state: ScanState = {
    listeners: [{ pid: 10, port: 9222, command: 'Electron', cwd: `${ROOT}/workdir` }],
    procs: new Map([
      [
        10,
        {
          args: `${electronBundle}/Contents/MacOS/Electron .`,
          app: 'My App',
          bundle: electronBundle,
          unsettled: false,
        },
      ],
    ]),
    devtools: () => false,
  }
  let ready = false
  const { detector, counts } = scan(state, () => ready)

  await detector.detect(resolveTask)
  let envs = await detector.detect(resolveTask)

  assert.equal(byKind(envs, 'server').url, 'http://localhost:9222')
  ready = true
  envs = await detector.detect(resolveTask)
  assert.equal(envs.length, 1)
  assert.equal(envs[0]?.kind, 'app')
  assert.equal(envs[0]?.detail, 'Remote debugging on localhost:9222')
  const settled = counts.probes

  await detector.detect(resolveTask)
  assert.equal(counts.probes, settled)
})

test('rechecks that never settle are spaced out', async () => {
  const state: ScanState = {
    listeners: [{ pid: 10, port: 3000, command: 'Electron', cwd: `${ROOT}/workdir` }],
    procs: new Map([
      [
        10,
        {
          args: `${electronBundle}/Contents/MacOS/Electron .`,
          app: '',
          bundle: '',
          unsettled: true,
        },
      ],
    ]),
    devtools: () => false,
  }
  const { detector, counts } = scan(state)

  for (let i = 0; i < 45; i += 1) await detector.detect(resolveTask)
  assert.equal(counts.inspected, 9)
  assert.equal(counts.probes, 9)
  state.listeners = []
  await detector.detect(resolveTask)
  assert.deepEqual(detector.rechecks(), { processes: 0, ports: 0 })
})

test('a debug port of a process without windows is left out', async () => {
  const state: ScanState = {
    listeners: [{ pid: 10, port: 9333, command: 'chrome', cwd: `${ROOT}/workdir` }],
    procs: new Map([
      [
        10,
        {
          args: '/opt/chrome/chrome --headless --remote-debugging-port=9333',
          app: '',
          bundle: '',
          unsettled: false,
        },
      ],
    ]),
    devtools: () => false,
  }
  const { detector, counts } = scan(state)

  await detector.detect(resolveTask)
  assert.deepEqual(await detector.detect(resolveTask), [])
  assert.equal(counts.probes, 0)
})

test('each process is inspected once until it stops listening', async () => {
  const state: ScanState = {
    listeners: [{ pid: 10, port: 5173, command: 'node', cwd: `${ROOT}/workdir` }],
    procs: new Map([
      [10, { args: 'node vite', app: '', bundle: '', unsettled: false }],
      [11, { args: 'node vite', app: '', bundle: '', unsettled: false }],
    ]),
    devtools: () => false,
  }
  const inspected = new Map<number, number>()
  const detector = new EnvironmentDetector({
    list: async () => state.listeners,
    inspect: async (pids) => {
      const out = new Map<number, ProcessInfo>()

      for (const pid of pids) {
        inspected.set(pid, (inspected.get(pid) ?? 0) + 1)
        const proc = state.procs.get(pid)

        if (proc) out.set(pid, proc)
      }

      return out
    },
    isDevTools: async () => false,
  })

  await detector.detect(resolveTask)
  await detector.detect(resolveTask)
  state.listeners[0] = { pid: 11, port: 5173, command: 'node', cwd: `${ROOT}/workdir` }
  await detector.detect(resolveTask)
  assert.equal(inspected.get(10), 1)
  assert.equal(inspected.get(11), 1)
  assert.equal(detector.hasProcess(10), false)
})

test('ps arguments name the debug port they were given', () => {
  const got = parsePsArgs(
    '  4210 /Users/me/My App.app/Contents/MacOS/My App . --remote-debugging-port=9724\n  99 node vite\nbogus\n',
  )

  assert.equal(got.size, 2)
  assert.equal(
    got.get(4210)?.args,
    '/Users/me/My App.app/Contents/MacOS/My App . --remote-debugging-port=9724',
  )
  const app = got.get(4210)
  const node = got.get(99)

  assert.equal(node?.args, 'node vite')
  assert.ok(app)
  assert.ok(node)
  assert.equal(debugsOn(app, 9724), true)
  assert.equal(debugsOn(app, 972), false)
  assert.equal(debugsOn(node, 9724), false)
})

test('a DevTools endpoint is recognized and an ordinary page is not', async () => {
  const cdp = createServer((request, response) => {
    if (request.url !== '/json/version') {
      response.statusCode = 404
      response.end()

      return
    }
    response.end(
      JSON.stringify({
        Browser: 'Chrome/152',
        'Protocol-Version': '1.3',
        webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/browser/x',
      }),
    )
  })
  const web = createServer((_request, response) => {
    response.end('<html>app</html>')
  })

  await new Promise<void>((resolve) => cdp.listen(0, '127.0.0.1', () => resolve()))
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', () => resolve()))
  try {
    const cdpPort = (cdp.address() as AddressInfo).port
    const webPort = (web.address() as AddressInfo).port

    assert.equal(await probeDevTools(cdpPort), true)
    assert.equal(await probeDevTools(webPort), false)
  } finally {
    cdp.close()
    web.close()
  }
})

function environment(overrides: Partial<LocalEnvironment>): LocalEnvironment {
  return {
    key: 'k',
    sessionId: 's',
    source: 'detected',
    kind: 'server',
    name: 'node',
    url: '',
    port: 1,
    state: 'running',
    detail: '',
    startedAt: new Date(0),
    dir: ROOT,
    pid: 10,
    bundle: '',
    ...overrides,
  }
}

test('focus and stop refuse anything this scan does not own', async () => {
  const detector = new EnvironmentDetector({
    list: async () => [],
    inspect: async () => new Map(),
    isDevTools: async () => false,
  })

  await assert.rejects(() => detector.focus(environment({ kind: 'server', pid: 10 })), isGone)
  await assert.rejects(() => detector.focus(environment({ kind: 'app', pid: 0 })), isGone)
  await assert.rejects(() => detector.stop(environment({ pid: process.pid })), isUnknown)
})

test('stop signals the listening process and waits until the port is free', async () => {
  let now = 0
  const listeners: Listener[] = [{ pid: 4242, port: 3000, command: 'node', cwd: `${ROOT}/app` }]
  const signals: NodeJS.Signals[] = []
  const detector = new EnvironmentDetector({
    list: async () => listeners,
    inspect: async () => new Map(),
    isDevTools: async () => false,
    signal(pid, signame) {
      assert.equal(pid, 4242)
      signals.push(signame)
      listeners.splice(0, listeners.length)
    },
    clock: () => now,
    pause: async (ms) => {
      now += ms
    },
  })

  await detector.stop(environment({ pid: 4242, port: 3000, name: 'node' }))
  assert.deepEqual(signals, ['SIGTERM'])
})
