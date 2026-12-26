// #5543: a turn still running when the tunnel reconnects must hold off the CLI host's own update.
// Driven through the host's wiring as it is (cliAutoUpdate and its timer, the real tunnel client),
// so it also runs against code from before the fix.

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { autoInstallFiles, cliAutoUpdate } from './cli-auto-update.ts'
import { RuntimeTunnelClient } from './tunnel-client.ts'

type Listener = (event: { data?: unknown; code?: number }) => void

class FakeSocket {
  readyState = 0
  private listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  emit(type: string, event: { data?: unknown; code?: number } = {}) {
    if (type === 'open') this.readyState = 1
    if (type === 'close') this.readyState = 3
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  sent: string[] = []

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    if (this.readyState === 3) return
    this.emit('close', { code: 1000 })
  }
}

/** An openab whose control connection answers `_openab/runtime/state` with `turn()`. */
function openab(turn: () => boolean) {
  const socket = new FakeSocket()

  socket.send = (data) => {
    const { id, method } = JSON.parse(data) as { id: number; method: string }
    const result =
      method === 'initialize' ? {} : { sessions: [{ state: turn() ? 'active' : 'idle' }] }

    queueMicrotask(() => socket.emit('message', { data: JSON.stringify({ id, result }) }))
  }
  queueMicrotask(() => socket.emit('open'))

  return socket
}

/** Whether the check just fired started `nuphos update`; it settles in real time. */
async function updated(home: string) {
  const until = performance.now() + 1_000

  while (performance.now() < until && !existsSync(autoInstallFiles(home).tried))
    await new Promise((resolve) => setImmediate(resolve))

  return existsSync(autoInstallFiles(home).tried)
}

test('a CLI host does not update itself mid-turn after its tunnel reconnects (#5543)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  t.mock.method(globalThis, 'fetch', async () => new Response('0.31.0'))
  let turn = true
  const home = mkdtempSync(join(tmpdir(), 'cli-auto-update-'))
  const { activity } = cliAutoUpdate(
    () => 'http://api.test',
    () => {
      /* No status card here. */
    },
    undefined,
    {
      NUPHOS_AGENT_HOME: home,
      NUPHOS_CLI_VERSION: '0.30.0',
      NUPHOS_CLI_EXE: process.execPath,
      NUPHOS_AUTO_UPDATE_CHECK_SECONDS: '5',
    },
  )
  const backends: FakeSocket[] = []
  const client = new RuntimeTunnelClient({
    activity,
    connectBackend: () => {
      backends.push(new FakeSocket())

      return backends.at(-1) as FakeSocket
    },
    connectRuntime: (purpose) => {
      if (purpose !== 'control') return new FakeSocket()

      return openab(() => turn)
    },
    status: () => ({ agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } } }),
  })
  const receive = (frame: object) =>
    backends.at(-1)?.emit('message', { data: JSON.stringify(frame) })

  try {
    client.start()
    backends.at(-1)?.emit('open')
    receive({ t: 'open', s: 'a', purpose: 'transport' })
    receive({ t: 'data', s: 'a', d: '{"id":7,"method":"session/prompt"}' })
    // The backend restarts; the tunnel comes back and resumes the session, sending no prompt.
    backends.at(-1)?.emit('close', { code: 1012 })
    t.mock.timers.tick(1_000)
    backends.at(-1)?.emit('open')
    receive({ t: 'open', s: 'b', purpose: 'transport' })
    receive({ t: 'data', s: 'b', d: '{"id":1,"method":"session/resume"}' })
    // The next check runs while the turn still does.
    t.mock.timers.tick(4_000)
    assert.equal(await updated(home), false, 'the CLI host started `nuphos update` mid-turn')
    // The turn ends: the check after it updates.
    turn = false
    t.mock.timers.tick(5_000)
    assert.equal(await updated(home), true)
  } finally {
    client.stop()
  }
})
