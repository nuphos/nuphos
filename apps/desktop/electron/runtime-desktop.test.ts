import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock, test } from 'node:test'

import type { WebContents } from 'electron'

const noop = () => {}

mock.module('./account-request.ts', {
  namedExports: {
    signedIn: () =>
      Promise.resolve({
        epoch: 1,
        api: 'https://api.example.test',
        token: 'token',
        userId: 'u1',
        signal: new AbortController().signal,
      }),
    stillCurrent: noop,
  },
})
mock.module('./auth-session.ts', {
  namedExports: { authSession: { subscribe: () => noop } },
})

class FakeSocket extends EventTarget {
  closed = 0
  close() {
    this.closed++
  }
  send = noop
}
const sockets: FakeSocket[] = []
/** How each dialed socket reports the status the backend refused it with. */
const refusals: ((status: number, reason?: string) => void)[] = []

const urls: string[] = []

globalThis.WebSocket = class extends FakeSocket {
  constructor(url: URL) {
    super()
    sockets.push(this)
    urls.push(String(url))
  }
} as never

mock.module('./backend-socket.ts', {
  namedExports: {
    dialBackend: (url: URL, _headers: unknown, onRefused: (status: number) => void) => {
      refusals.push(onRefused)

      return new WebSocket(String(url).replace(/^http/u, 'ws'))
    },
  },
})

const { RuntimeDesktopSessions } = await import('./runtime-desktop.ts')
const target = { teamId: 'team', sessionId: 'session', display: 1 }
const PAGE_EVENTS = ['destroyed', 'render-process-gone', 'did-start-navigation']

function page() {
  const sent: unknown[] = []
  const emitter = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (_channel: string, event: unknown) => sent.push(event),
  })

  return {
    emitter,
    owner: emitter as unknown as WebContents,
    sent,
    listeners: () => PAGE_EVENTS.reduce((n, event) => n + emitter.listenerCount(event), 0),
  }
}

test('closing desktops leaves no listener on the window', async () => {
  const desktops = new RuntimeDesktopSessions()
  const { owner, listeners } = page()

  for (let i = 0; i < 5; i++) {
    await desktops.start(owner, `view-${String(i)}`, target)
    desktops.close(owner, `view-${String(i)}`)
  }
  assert.equal(listeners(), 0)
})

test('a reload closes the old page’s desktop socket', async () => {
  const desktops = new RuntimeDesktopSessions()
  const { emitter, owner } = page()

  await desktops.start(owner, 'view', target)
  emitter.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  assert.equal(sockets.at(-1)?.closed, 1)
  // The id is free again for the reloaded page.
  await desktops.start(owner, 'view', target)
  assert.equal(sockets.at(-1)?.closed, 0)
})

test('only runtime/<id> reaches the runtime route; a conversation id stays one segment', async () => {
  const desktops = new RuntimeDesktopSessions()
  const { owner } = page()
  const base = 'wss://api.example.test/teams/team/runtime-desktop'

  for (const sessionId of ['runtime/local_u1_d-1', 'runtime', 'c0ffee-1']) {
    await desktops.start(owner, sessionId, { teamId: 'team', sessionId, display: 2 })
    desktops.close(owner, sessionId)
  }
  assert.deepEqual(urls.slice(-3), [
    `${base}/runtime/local_u1_d-1/2?binary=1`,
    `${base}/runtime/2?binary=1`,
    `${base}/c0ffee-1/2?binary=1`,
  ])
})

test('an id that is not a plain id opens no desktop', async () => {
  const desktops = new RuntimeDesktopSessions()
  const { owner } = page()
  const dialed = urls.length
  const ids = ['', '.', '..', 'runtime/', 'runtime/.', 'runtime/..', '../agent', 'a/b', 'r 1']

  for (const sessionId of ids) {
    await assert.rejects(
      desktops.start(owner, sessionId, { teamId: 'team', sessionId, display: 2 }),
    )
  }
  assert.equal(urls.length, dialed)
})

test("a computer card's other computer goes along, since display numbers are per computer", async () => {
  const desktops = new RuntimeDesktopSessions()
  const { owner } = page()
  const target = { teamId: 'team', sessionId: 'chat', display: 2 }

  await desktops.start(owner, 'mac', { ...target, deviceId: 'mac 1' })
  desktops.close(owner, 'mac')
  await desktops.start(owner, 'own', target)
  desktops.close(owner, 'own')
  assert.deepEqual(urls.slice(-2), [
    'wss://api.example.test/teams/team/runtime-desktop/chat/2?device=mac+1&binary=1',
    'wss://api.example.test/teams/team/runtime-desktop/chat/2?binary=1',
  ])
})

test('binary frames reach the page as bytes; an older backend’s base64 text as it is', async () => {
  const desktops = new RuntimeDesktopSessions()
  const { owner, sent } = page()

  await desktops.start(owner, 'view', target)
  const socket = sockets.at(-1) as FakeSocket & { binaryType?: string }

  assert.equal(socket.binaryType, 'arraybuffer')
  socket.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([1, 2, 3]).buffer }))
  socket.dispatchEvent(new MessageEvent('message', { data: 'AQID' }))
  assert.deepEqual(sent, [
    { id: 'view', type: 'data', data: new Uint8Array([1, 2, 3]).buffer },
    { id: 'view', type: 'data', data: 'AQID' },
  ])
  desktops.close(owner, 'view')
})

test('the status and reason the backend refused a desktop with reach the view', async () => {
  const desktops = new RuntimeDesktopSessions()
  const { owner, sent } = page()

  await desktops.start(owner, 'refused', target)
  refusals.at(-1)?.(409, 'Stopped.')
  sockets.at(-1)?.dispatchEvent(new Event('close'))
  await desktops.start(owner, 'dropped', target)
  sockets.at(-1)?.dispatchEvent(new Event('close'))
  assert.deepEqual(sent, [
    { id: 'refused', type: 'close', refused: 409, reason: 'Stopped.' },
    { id: 'dropped', type: 'close' },
  ])
})
