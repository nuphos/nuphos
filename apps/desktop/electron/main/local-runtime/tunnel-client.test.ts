import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { callSealed, sealedCall } from '../../vault/computer-call.ts'
import { openField } from '../../vault/envelope.ts'
import { sealedTeams } from '../../vault/sealed-teams.ts'
import { AUTO_INSTALL_IDLE_SECONDS, shouldAutoInstall } from '../auto-update.ts'

import { askInTurn } from './runtime-turn.ts'
import { RuntimeTaskActivity } from './sleep-prevention.ts'
import { RuntimeTunnelClient } from './tunnel-client.ts'
import { TUNNEL_IDLE_TIMEOUT_MS, tunnelIdleTimeout } from './tunnel-idle.ts'

type Listener = (event: { data?: unknown; code?: number }) => void

class FakeSocket {
  readyState = 0
  sent: string[] = []
  bytes: Buffer[] = []
  closed = false
  closeReason: string | undefined
  private listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  emit(type: string, event: { data?: unknown; code?: number } = {}) {
    if (type === 'open') this.readyState = 1
    if (type === 'close') this.readyState = 3
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  send(data: string | Buffer) {
    if (typeof data === 'string') this.sent.push(data)
    else this.bytes.push(data)
  }

  close(code?: number, reason?: string) {
    if (this.closed) return
    this.closed = true
    this.closeReason = reason
    this.emit('close', { code: code ?? 1000 })
  }
}

function setup(runtimeUp = true) {
  const backends: FakeSocket[] = []
  const reclaims: boolean[] = []
  const runtimes: { purpose: string; socket: FakeSocket }[] = []
  const changes: [boolean, boolean][] = []
  const activity = new RuntimeTaskActivity(() => {
    /* State is checked below. */
  })
  const client = new RuntimeTunnelClient({
    activity,
    connectBackend: (reclaim) => {
      const socket = new FakeSocket()

      backends.push(socket)
      reclaims.push(reclaim)

      return socket
    },
    connectRuntime: (purpose, provider) => {
      if (!runtimeUp) return null
      const socket = new FakeSocket()

      runtimes.push({ purpose: `${provider}:${purpose}`, socket })

      return socket
    },
    status: () => ({ agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } } }),
    onChange: (connected, superseded) => changes.push([connected, superseded]),
  })

  client.start()
  const backend = () => backends.at(-1) as FakeSocket
  const frames = () => backend().sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)

  return { client, backends, reclaims, backend, runtimes, frames, changes, activity }
}

test('connected once the socket opens, and it announces the runtime status', () => {
  const { backend, frames, changes, client } = setup()

  backend().emit('open')

  assert.equal(frames()[0]?.t, 'status')
  assert.deepEqual(changes, [[true, false]])
  client.stop()
})

test('relays a stream to that agent’s loopback runtime with the key for its purpose', () => {
  const { backend, runtimes, frames, client } = setup()

  backend().emit('open')
  backend().emit('message', {
    data: JSON.stringify({ t: 'open', s: 's1', purpose: 'control', provider: 'codex' }),
  })
  backend().emit('message', { data: JSON.stringify({ t: 'data', s: 's1', d: 'early' }) })
  const runtime = runtimes[0]

  assert.equal(runtime?.purpose, 'codex:control')
  runtime?.socket.emit('open')
  assert.deepEqual(runtime?.socket.sent, ['early'])
  runtime?.socket.emit('message', { data: 'reply' })
  assert.deepEqual(frames().slice(1), [
    { t: 'opened', s: 's1' },
    { t: 'data', s: 's1', d: 'reply' },
  ])
  backend().emit('message', { data: JSON.stringify({ t: 'close', s: 's1' }) })
  assert.equal(runtime?.socket.closed, true)
  client.stop()
})

test('a stream the backend takes in binary sends its bytes as binary frames; others in base64', () => {
  const { backend, runtimes, frames, client } = setup()

  backend().emit('open')
  for (const [s, binary] of [
    ['bin', true],
    ['b64', false],
  ] as const)
    backend().emit('message', {
      data: JSON.stringify({ t: 'open', s, purpose: 'transport', provider: 'claude-code', binary }),
    })
  for (const { socket } of runtimes) {
    socket.emit('open')
    socket.emit('message', { data: Buffer.from([0, 255]) })
  }
  assert.deepEqual(backend().bytes, [Buffer.from([3, ...Buffer.from('bin'), 0, 255])])
  assert.deepEqual(frames().slice(-3), [
    { t: 'opened', s: 'bin' },
    { t: 'opened', s: 'b64' },
    { t: 'data', s: 'b64', d: 'AP8=' },
  ])
  client.stop()
})

test('a runtime socket that errors while connecting closes once and frees its stream', () => {
  const { backend, runtimes, frames, client } = setup()

  backend().emit('open')
  backend().emit('message', {
    data: JSON.stringify({ t: 'open', s: 's1', purpose: 'transport', provider: 'claude-code' }),
  })
  const socket = runtimes[0]?.socket as FakeSocket
  let closes = 0

  // Like undici: close() on a CONNECTING socket fails the connection, firing
  // `error` synchronously before `close`. Reacting to `error` with close() recursed.
  socket.close = () => {
    closes += 1
    if (closes > 1) throw new Error('close() re-entered from the error listener')
    socket.emit('error')
    socket.emit('close', { code: 1006 })
  }
  backend().emit('message', { data: JSON.stringify({ t: 'close', s: 's1' }) })
  assert.equal(closes, 1)

  // A connection that fails on its own still tells the backend the stream ended.
  backend().emit('message', {
    data: JSON.stringify({ t: 'open', s: 's2', purpose: 'transport', provider: 'claude-code' }),
  })
  const failed = runtimes[1]?.socket as FakeSocket

  failed.emit('error')
  failed.emit('close', { code: 1006 })
  assert.deepEqual(frames().slice(-1), [{ t: 'close', s: 's2' }])
  backend().emit('message', { data: JSON.stringify({ t: 'data', s: 's2', d: 'late' }) })
  assert.deepEqual(failed.sent, [])
  client.stop()
})

test('a call sealed for a conversation reaches its tool only where the team key is held', async () => {
  const key = randomBytes(32)
  const keys = new Map([[1, key]])
  const chat = { teamId: 'team-1', conversationId: 'chat-1' }
  const bound = { teamId: 'team-1', kind: 'message', recordId: 'chat-1', field: 'text' } as const
  const { call } = callSealed(
    'local_exec',
    { device: 'mac', command: 'ls' },
    { ...chat, version: 1, key, keys },
  )
  const dir = mkdtempSync(path.join(tmpdir(), 'sealed-teams-'))

  for (const teams of [
    undefined,
    sealedTeams(
      async () => keys,
      dir,
      () => 'mac',
    ),
  ]) {
    const backend = new FakeSocket()
    const tool = new FakeSocket()
    const client = new RuntimeTunnelClient({
      activity: new RuntimeTaskActivity(() => {}),
      connectBackend: () => backend,
      connectRuntime: () => null,
      connectExec: () => tool,
      connectTerminal: () => new FakeSocket(),
      sealedTeams: teams,
      status: () => ({ agents: {} }),
      onChange: () => {},
    })
    const frames = () => backend.sent.map((raw) => JSON.parse(raw))
    const tell = (frame: object) => backend.emit('message', { data: JSON.stringify(frame) })

    client.start()
    backend.emit('open')
    assert.equal(frames()[0].status.sealedTools, Boolean(teams))
    assert.equal(frames()[0].status.sealedSettings, Boolean(teams))
    tell({ t: 'open', s: 's1', purpose: 'exec', e2e: { ...chat, call } })
    if (!teams) {
      assert.equal(frames().at(-1).t, 'close', 'it is refused, not run as it came')
      client.stop()
      continue
    }
    tool.emit('open')
    tell({ t: 'data', s: 's1', d: 'rm -r notes' })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(tool.sent, ['ls'])
    tool.emit('message', { data: JSON.stringify({ stdout: 'notes', stderr: '', exitCode: 0 }) })
    const { stdout } = JSON.parse(frames().at(-1).d)

    assert.equal(
      openField(() => key, bound, stdout),
      'notes',
    )
    tell({ t: 'open', s: 's2', purpose: 'terminal', teamId: 'team-1' })
    assert.deepEqual([frames().at(-1).t, frames().at(-1).s], ['close', 's2'], 'unsealed')
    client.stop()
  }
})

test('settings sealed for this computer reach it opened', async () => {
  const key = randomBytes(32)
  const backend = new FakeSocket()
  const requests: unknown[] = []
  const client = new RuntimeTunnelClient({
    connectBackend: () => backend,
    connectRuntime: () => null,
    instances: async (request) => {
      requests.push(request)

      return {}
    },
    sealedTeams: sealedTeams(
      async () => new Map([[1, key]]),
      mkdtempSync(path.join(tmpdir(), 'sealed-teams-')),
      () => 'mac',
    ),
    status: () => ({ agents: {} }),
  })
  const tell = (frame: object) => backend.emit('message', { data: JSON.stringify(frame) })
  const value = { baseUrl: 'https://gw.example.com/v1', models: ['m'] }
  const request = { method: 'setCustomProvider', provider: 'codex', teamId: 'team-1' }
  const sealed = sealedCall(
    { teamId: 'team-1', conversationId: 'mac', version: 1, key },
    'mac',
    request.method,
    { agent: 'codex', value },
  )

  client.start()
  backend.emit('open')
  tell({ t: 'open', s: 'set', purpose: 'instances' })
  tell({ t: 'data', s: 'set', d: JSON.stringify({ ...request, value: { sealed } }) })
  await new Promise((resolve) => setImmediate(resolve))
  client.stop()
  assert.deepEqual(requests, [{ ...request, value }])
})

test('refuses streams while the runtime is not up', () => {
  const { backend, frames, client } = setup(false)

  backend().emit('open')
  backend().emit('message', { data: JSON.stringify({ t: 'open', s: 's1', purpose: 'transport' }) })

  assert.equal(frames().at(-1)?.t, 'close')
  client.stop()
})

test('answers pings', () => {
  const { backend, frames, client } = setup()

  backend().emit('open')
  backend().emit('message', { data: JSON.stringify({ t: 'ping' }) })

  assert.equal(frames().at(-1)?.t, 'pong')
  client.stop()
})

test('a backend restart or dropped network reconnects with backoff', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { backend, backends, changes, client } = setup()

  backend().emit('open')
  backend().emit('close', { code: 1006 })

  assert.deepEqual(changes.at(-1), [false, false])
  assert.equal(backends.length, 1)
  t.mock.timers.tick(500)
  assert.equal(backends.length, 2)
  client.stop()
})

test('a failed dial that fires no close event still ends, without the silence wait', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { backend, backends, runtimes, frames, client } = setup()

  // Node 22 before 22.24 fires only `error`, with the socket still CONNECTING.
  backend().emit('error')
  t.mock.timers.tick(500)
  assert.equal(backends.length, 2)

  backend().emit('open')
  backend().emit('message', {
    data: JSON.stringify({ t: 'open', s: 's1', purpose: 'transport', provider: 'claude-code' }),
  })
  runtimes[0]?.socket.emit('error')
  assert.deepEqual(frames().at(-1), { t: 'close', s: 's1' })
  client.stop()
})

test('a state listener that throws on disconnect does not stop the redial', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const warn = t.mock.method(console, 'warn', () => {})
  const backends: FakeSocket[] = []
  let broken = true
  const client = new RuntimeTunnelClient({
    connectBackend: () => {
      const socket = new FakeSocket()

      backends.push(socket)

      return socket
    },
    connectRuntime: () => null,
    status: () => ({ agents: {} }),
    onChange: (connected) => {
      if (!connected && broken) throw new Error('Object has been destroyed')
    },
  })

  client.start()
  // Each way a tunnel is lost: closed, errored, silent.
  backends.at(-1)?.emit('open')
  backends.at(-1)?.emit('close', { code: 1006 })
  t.mock.timers.tick(10_000)
  assert.equal(backends.length, 2)
  backends.at(-1)?.emit('error')
  backends.at(-1)?.emit('close', { code: 1006 })
  t.mock.timers.tick(10_000)
  assert.equal(backends.length, 3)
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS)
  t.mock.timers.tick(10_000)
  assert.equal(backends.length, 4)
  assert.equal(warn.mock.callCount(), 3)
  broken = false
  client.stop()
})

test('a silent socket is redialed, and kept until the new tunnel can take over', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { backend, backends, client } = setup()

  backend().emit('open')
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS)
  t.mock.timers.tick(500)
  assert.equal(backends.length, 2)
  // Closing it first would end every stream on it before a tunnel exists to take them (#3366).
  assert.equal(backends[0]?.closed, false)
  backends[1]?.emit('open')
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS)
  assert.equal(backends[0]?.closed, true)
  assert.equal(backends[1]?.closed, false)
  client.stop()
})

test('a slow handshake does not cut the opened tunnel before its first ping', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { backend, backends, client } = setup()

  t.mock.timers.tick(10_000)
  backend().emit('open')
  // The backend pings 5s after it accepts the socket.
  t.mock.timers.tick(5_000)
  backend().emit('message', { data: JSON.stringify({ t: 'ping' }) })
  assert.equal(backends[0]?.closed, false)
  assert.equal(backends.length, 1)
  client.stop()
})

test('once back, it tells the backend why it gave up the last tunnel, and only once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { backend, frames, client } = setup()

  backend().emit('open')
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS)
  t.mock.timers.tick(500)
  // A redial that fails does not replace the drop being reported.
  backend().emit('error')
  backend().emit('close', { code: 1006 })
  t.mock.timers.tick(1_000)
  backend().emit('open')

  assert.deepEqual(
    frames().filter((frame) => frame.t === 'dropped'),
    [{ t: 'dropped', reason: 'idle', silentMs: TUNNEL_IDLE_TIMEOUT_MS }],
  )
  backend().emit('close', { code: 1006 })
  t.mock.timers.tick(500)
  backend().emit('open')
  assert.deepEqual(
    frames().filter((frame) => frame.t === 'dropped'),
    [{ t: 'dropped', reason: 'closed', code: 1006, silentMs: 0 }],
  )
  client.stop()
})

test('a tunnel that fails reports the close code that followed the error', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { backend, backends, frames, client } = setup()

  backend().emit('open')
  // Like undici: a connection that fails fires `error`, then `close` with the code that says why.
  backend().emit('error')
  backend().emit('close', { code: 1009 })
  t.mock.timers.tick(500)
  assert.equal(backends.length, 2)
  backend().emit('open')

  assert.deepEqual(
    frames().filter((frame) => frame.t === 'dropped'),
    [{ t: 'dropped', reason: 'closed', code: 1009, silentMs: 0 }],
  )
  client.stop()
})

test('a dial that never opened is not reported as a lost tunnel', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { backend, frames, client } = setup()

  backend().emit('close', { code: 1006 })
  t.mock.timers.tick(500)
  backend().emit('open')

  assert.equal(frames().filter((frame) => frame.t === 'dropped').length, 0)
  client.stop()
})

test('waking up redials at once instead of waiting out the backoff', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { backend, backends, client } = setup()

  // The tunnel is down and waiting out the backoff; the wake skips the rest of the wait.
  backend().emit('open')
  backend().emit('close', { code: 1006 })
  assert.equal(backends.length, 1)
  client.reconnectNow()

  assert.equal(backends.length, 2)
  client.stop()
})

test('waking up leaves a tunnel that is still answering alone', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { backends, client } = setup()

  backends[0]?.emit('open')
  t.mock.timers.tick(4_200)
  // A computer that wakes and is unlocked sends both hints, one after the other.
  client.reconnectNow()
  client.reconnectNow()

  assert.equal(backends.length, 1, 'a computer that has a tunnel is not given another')
  assert.equal(backends[0]?.closed, false, 'the tunnel that was serving keeps its streams')

  // The wake only restarts the window the tunnel has to answer in, counted from the wake.
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS - 1)
  assert.equal(backends.length, 1)
  t.mock.timers.tick(1)
  t.mock.timers.tick(500)
  assert.equal(backends.length, 2, 'silence past that window still replaces it')
  client.stop()
})

test('a takeover by another app on this computer asks back until that app is gone', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { backend, reclaims, changes, client } = setup()

  backend().emit('open')
  backend().emit('close', { code: 4000 })
  assert.deepEqual(changes.at(-1), [false, true])

  // Asks back with backoff, and the backend refuses while the other app holds it.
  t.mock.timers.tick(500)
  assert.deepEqual(reclaims, [false, true])
  backend().emit('error')
  backend().emit('close', { code: 1006 })
  assert.deepEqual(changes.at(-1), [false, true])

  // The other app is gone: the next ask gets the computer back, and later dials are normal.
  t.mock.timers.tick(1_000)
  backend().emit('open')
  assert.deepEqual(changes.at(-1), [true, false])
  backend().emit('close', { code: 1006 })
  t.mock.timers.tick(500)
  assert.deepEqual(reclaims, [false, true, true, false])
  client.stop()
})

test('a revoked computer stops redialing and says so once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let revoked = 0
  const changes: [boolean, boolean, boolean | undefined][] = []
  const backends: FakeSocket[] = []
  const client = new RuntimeTunnelClient({
    connectBackend: () => {
      const socket = new FakeSocket()

      backends.push(socket)

      return socket
    },
    connectRuntime: () => null,
    status: () => ({ agents: {} }),
    onRevoked: () => revoked++,
    onChange: (connected, superseded, wasRevoked) =>
      changes.push([connected, superseded, wasRevoked]),
  })

  client.start()
  backends[0]?.emit('open')
  backends[0]?.emit('close', { code: 4003 })
  t.mock.timers.tick(60_000)

  assert.equal(revoked, 1)
  assert.equal(backends.length, 1)
  // The app shows why it stays down, not that it is reconnecting.
  assert.deepEqual(changes.at(-1), [false, false, true])
})

test('stopping drops every stream and the socket', () => {
  const { backend, runtimes, client } = setup()

  backend().emit('open')
  backend().emit('message', { data: JSON.stringify({ t: 'open', s: 's1', purpose: 'transport' }) })
  client.stop()

  assert.equal(runtimes[0]?.socket.closed, true)
  assert.equal(backend().closed, true)
})

test('a stop says it stopped, so the backend can tell it from a reconnect', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { backends, client } = setup()

  backends[0]?.emit('open')
  // Silence replaces it, and the socket it replaced is held open until the redial speaks.
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS)
  t.mock.timers.tick(500)
  backends[1]?.emit('open')
  client.stop()

  // Stopping closes the socket the redial replaced too, still as a reconnect.
  assert.equal(backends[0]?.closeReason, 'reconnecting')
  assert.equal(backends[1]?.closeReason, 'stopped')
})

test('local exec uses the same tunnel when no local agent is installed', () => {
  const backend = new FakeSocket()
  const exec = new FakeSocket()
  const client = new RuntimeTunnelClient({
    connectBackend: () => backend,
    connectRuntime: () => null,
    connectExec: () => exec,
    status: () => ({ agents: {} }),
  })

  client.start()
  backend.emit('open')
  assert.equal(JSON.parse(backend.sent[0] ?? '{}').status.localExec, true)
  backend.emit('message', { data: JSON.stringify({ t: 'open', s: 'exec-1', purpose: 'exec' }) })
  exec.emit('open')
  backend.emit('message', { data: JSON.stringify({ t: 'data', s: 'exec-1', d: 'echo ok' }) })
  assert.deepEqual(exec.sent, ['echo ok'])
  client.stop()
  assert.equal(exec.closed, true)
  const count = backend.sent.length

  exec.emit('message', { data: 'late result from old session' })
  assert.equal(backend.sent.length, count)
})

test('a socket that never finishes closing still redials after idle', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets: FakeSocket[] = []
  const client = new RuntimeTunnelClient({
    connectBackend: () => {
      const socket = new FakeSocket()

      socket.close = () => {}
      sockets.push(socket)

      return socket
    },
    connectRuntime: () => null,
    status: () => ({ agents: {} }),
  })

  client.start()
  sockets[0]?.emit('open')
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS)
  t.mock.timers.tick(500)
  assert.equal(sockets.length, 2)
  client.stop()
})

test('file reads use their own bounded stream and are closed on logout', () => {
  const backend = new FakeSocket()
  const file = new FakeSocket()
  const client = new RuntimeTunnelClient({
    connectBackend: () => backend,
    connectRuntime: () => {
      throw new Error('file read must not become an agent prompt')
    },
    connectFile: () => file,
    status: () => ({ agents: {} }),
  })

  client.start()
  backend.emit('open')
  backend.emit('message', { data: JSON.stringify({ t: 'open', s: 'file-1', purpose: 'file' }) })
  file.emit('open')
  backend.emit('message', {
    data: JSON.stringify({ t: 'data', s: 'file-1', d: '{"path":"report.md"}' }),
  })
  assert.deepEqual(file.sent, ['{"path":"report.md"}'])
  file.emit('message', { data: '{"data":"aGk="}' })
  assert.ok(backend.sent.some((raw) => JSON.parse(raw).d === '{"data":"aGk="}'))
  client.stop()
  assert.equal(file.closed, true)
})

test("a file read for an agent instance opens that instance's file stream, or none", () => {
  const backend = new FakeSocket()
  const file = new FakeSocket()
  const asked: (string | undefined)[] = []
  const client = new RuntimeTunnelClient({
    connectBackend: () => backend,
    connectRuntime: () => null,
    connectFile: (instanceId) => {
      asked.push(instanceId)

      return instanceId === 'unknown' ? null : file
    },
    status: () => ({ agents: {} }),
  })
  const open = (s: string, instanceId?: string) =>
    backend.emit('message', {
      data: JSON.stringify({
        t: 'open',
        s,
        purpose: 'file',
        ...(instanceId ? { instanceId } : {}),
      }),
    })

  client.start()
  backend.emit('open')
  open('default')
  open('instance', 'i-1')
  open('gone', 'unknown')
  assert.deepEqual(asked, [undefined, 'i-1', 'unknown'])
  assert.ok(
    backend.sent.some((raw) => {
      const frame = JSON.parse(raw)

      return frame.t === 'close' && frame.s === 'gone'
    }),
  )
  client.stop()
})

test('dock terminals have a distinct capability and never fall through to local exec', () => {
  const backend = new FakeSocket()
  const terminal = new FakeSocket()
  const client = new RuntimeTunnelClient({
    connectBackend: () => backend,
    connectRuntime: () => null,
    connectExec: () => {
      throw new Error('Terminal request must not execute as shell text')
    },
    connectTerminal: () => terminal,
    status: () => ({ agents: {} }),
  })

  client.start()
  backend.emit('open')
  assert.equal(JSON.parse(backend.sent[0] ?? '{}').status.localTerminal, true)
  backend.emit('message', {
    data: JSON.stringify({ t: 'open', s: 'terminal-1', purpose: 'terminal' }),
  })
  terminal.emit('open')
  backend.emit('message', {
    data: JSON.stringify({ t: 'data', s: 'terminal-1', d: '{"action":"open"}' }),
  })
  assert.deepEqual(terminal.sent, ['{"action":"open"}'])
  client.stop()
})

/** An openab whose control connection answers `_openab/runtime/state` with `turn()`. */
function openab(turn: () => boolean) {
  const socket = new FakeSocket()
  const sent = socket.send.bind(socket)

  socket.send = (data) => {
    sent(data)
    const { id, method } = JSON.parse(String(data)) as { id: number; method: string }
    const result =
      method === 'initialize' ? {} : { sessions: [{ state: turn() ? 'active' : 'idle' }] }

    queueMicrotask(() => socket.emit('message', { data: JSON.stringify({ id, result }) }))
  }
  queueMicrotask(() => socket.emit('open'))

  return socket
}

test('a turn still running across a tunnel reconnect holds off the Desktop update (#5543)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let turn = true
  const backends: FakeSocket[] = []
  const asked: string[] = []
  const activity = new RuntimeTaskActivity()
  const client = new RuntimeTunnelClient({
    activity,
    connectBackend: () => {
      backends.push(new FakeSocket())

      return backends.at(-1) as FakeSocket
    },
    connectRuntime: (purpose, provider, instanceId) => {
      if (purpose !== 'control') return new FakeSocket()
      asked.push(instanceId ?? provider)

      return openab(() => turn)
    },
    status: () => ({
      agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } },
      instances: [{ instanceId: 'second', provider: 'codex', label: 'Second' }],
    }),
  })
  const receive = (frame: object) =>
    backends.at(-1)?.emit('message', { data: JSON.stringify(frame) })
  // What the Desktop decides (auto-update-electron.ts); the CLI host: update-across-reconnect.test.ts.
  const desktopInstalls = async () =>
    shouldAutoInstall({
      enabled: true,
      ready: true,
      failedBefore: false,
      busy: await activity.refresh(),
      idleSeconds: AUTO_INSTALL_IDLE_SECONDS,
    })

  try {
    client.start()
    backends.at(-1)?.emit('open')
    receive({ t: 'open', s: 'a', purpose: 'transport' })
    receive({ t: 'data', s: 'a', d: '{"id":7,"method":"session/prompt"}' })
    assert.equal(await desktopInstalls(), false)
    // The backend restarts; the tunnel comes back and resumes the session, sending no prompt.
    backends.at(-1)?.emit('close', { code: 1012 })
    t.mock.timers.tick(10_000)
    backends.at(-1)?.emit('open')
    receive({ t: 'open', s: 'b', purpose: 'transport' })
    receive({ t: 'data', s: 'b', d: '{"id":1,"method":"session/resume"}' })
    assert.equal(activity.busy(), true)
    assert.equal(await desktopInstalls(), false)
    // The turn ends: the next check installs.
    turn = false
    assert.equal(await desktopInstalls(), true)
    // Each check asks every agent running here, the added ones too.
    assert.deepEqual(asked, Array(3).fill(['claude-code', 'second']).flat())
  } finally {
    client.stop()
  }
})

test('an agent that does not answer counts as idle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const silent = new FakeSocket()
  const asking = askInTurn(silent)

  silent.emit('open')
  t.mock.timers.tick(3_000)
  assert.equal(await asking, false)
  assert.equal(silent.closed, true)
  const refusing = new FakeSocket()
  const refused = askInTurn(refusing)

  refusing.emit('open')
  refusing.emit('message', { data: '{"id":1,"error":{"code":-32003}}' })
  assert.equal(await refused, false)
})

test('instance RPC shares the tunnel and returns one result then closes', async () => {
  const backend = new FakeSocket()
  const requests: unknown[] = []
  const routes: unknown[] = []
  const client = new RuntimeTunnelClient({
    connectBackend: () => backend,
    connectRuntime: (_purpose, _provider, instanceId) => {
      routes.push(instanceId)

      return null
    },
    instances: async (request) => {
      requests.push(request)

      return { instance: request }
    },
    status: () => ({ agents: {} }),
  })

  client.start()
  backend.emit('open')
  const emit = (frame: object) => backend.emit('message', { data: JSON.stringify(frame) })
  const frames = () => backend.sent.map((raw) => JSON.parse(raw))

  assert.equal(frames()[0].status.agentInstances, true)
  assert.equal(frames()[0].status.agentReset, true)
  emit({ t: 'open', s: 'create', purpose: 'instances' })
  emit({ t: 'data', s: 'create', d: JSON.stringify({ method: 'create', instanceId: 'mock' }) })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(requests, [{ method: 'create', instanceId: 'mock' }])
  assert.deepEqual(frames().slice(-2), [
    { t: 'data', s: 'create', d: JSON.stringify({ ok: true, instance: requests[0] }) },
    { t: 'close', s: 'create' },
  ])
  emit({ t: 'open', s: 'unknown', purpose: 'control', provider: 'codex', instanceId: 'unknown' })
  assert.deepEqual(routes, ['unknown'])
  assert.equal(frames().at(-1).t, 'close')
  emit({ t: 'open', s: 'bad', purpose: 'instances' })
  emit({ t: 'data', s: 'bad', d: '{' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(JSON.parse(frames().at(-2).d).ok, false)
  client.stop()
})

for (const [purpose, capability] of [
  ['upload', 'localUpload'],
  ['download', 'localDownload'],
] as const) {
  test(`${purpose} is independently advertised and routed on the device tunnel`, () => {
    const backend = new FakeSocket()
    const stream = new FakeSocket()
    const client = new RuntimeTunnelClient({
      connectBackend: () => backend,
      connectRuntime: () => null,
      ...(purpose === 'upload'
        ? { connectUpload: () => stream }
        : { connectDownload: () => stream }),
      status: () => ({ agents: {} }),
    })

    client.start()
    backend.emit('open')
    const status = JSON.parse(backend.sent[0]!)

    assert.equal(status.status[capability], true)
    // Without instance requests the host cannot reset an agent either.
    assert.equal(status.status.agentReset, false)
    assert.equal(status.status[purpose === 'upload' ? 'localDownload' : 'localUpload'], false)
    backend.emit('message', { data: JSON.stringify({ t: 'open', s: purpose, purpose }) })
    stream.emit('open')
    backend.emit('message', {
      data: JSON.stringify({ t: 'data', s: purpose, d: 'fixture-request' }),
    })
    assert.deepEqual(stream.sent, ['fixture-request'])
    client.stop()
    assert.equal(stream.closed, true)
  })
}

test('a backend that pings faster gets proportionally less silence, never more', () => {
  assert.equal(tunnelIdleTimeout(undefined), 12_000)
  assert.equal(tunnelIdleTimeout(5_000), 12_000)
  assert.equal(tunnelIdleTimeout(2_000), 4_800)
  assert.equal(tunnelIdleTimeout(100), 500)
  assert.equal(tunnelIdleTimeout(60_000), 12_000)
  assert.equal(tunnelIdleTimeout(0), 12_000)
  assert.equal(tunnelIdleTimeout('2000'), 12_000)
})

test('the idle timeout follows the heartbeat each ping announces', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const { backend, backends, client } = setup()

  backend().emit('open')
  backend().emit('message', { data: JSON.stringify({ t: 'ping', every: 2_000 }) })
  t.mock.timers.tick(4_799)
  assert.equal(backends.length, 1)
  t.mock.timers.tick(1)
  t.mock.timers.tick(500)
  assert.equal(backends.length, 2)
  // A backend that does not say keeps the default.
  backends[1]?.emit('open')
  backends[1]?.emit('message', { data: JSON.stringify({ t: 'ping' }) })
  t.mock.timers.tick(TUNNEL_IDLE_TIMEOUT_MS - 1)
  assert.equal(backends.length, 2)
  client.stop()
})
