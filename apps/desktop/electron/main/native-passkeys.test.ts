import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mock, test } from 'node:test'

import type { NativePasskeys, PasskeyReply } from './native-passkeys.ts'

type Listener = (event: unknown, ...args: unknown[]) => unknown

const handlers = new Map<string, Listener>()
const listen = (channel: string, listener: Listener) => handlers.set(channel, listener)
let windowFocused = true
let agentTabOffScreen = false

mock.module('./local-runtime/browser-tabs.ts', {
  namedExports: { opensHiddenPopups: () => agentTabOffScreen },
})

mock.module('electron', {
  namedExports: {
    app: {},
    BrowserWindow: {
      fromWebContents: () => ({
        isFocused: () => windowFocused,
        getNativeWindowHandle: () => Buffer.alloc(8),
      }),
    },
    ipcMain: { on: listen, handle: listen },
  },
})
const { serveNativePasskeys } = await import('./native-passkeys.ts')

function setup() {
  const replies: ((reply: string) => void)[] = []
  let cancels = 0
  const native: NativePasskeys = {
    supported: () => true,
    request: (_window, _request, done) => replies.push(done),
    cancel: () => cancels++,
  }
  const session = {}

  windowFocused = true
  serveNativePasskeys(session as never, native)
  const tab = () => {
    const mainFrame = { origin: 'https://example.com' }
    const contents = Object.assign(new EventEmitter(), { session, mainFrame })

    return { sender: contents, senderFrame: mainFrame }
  }
  const ask = async (event: unknown, id: number) =>
    (await handlers.get('browser-passkey:native-request')!(event, id, {
      type: 'get',
      challenge: 'AQID',
    })) as PasskeyReply
  const abort = (event: unknown, id: number) =>
    handlers.get('browser-passkey:native-abort')!(event, id)
  const answer = (index: number, id: string) => replies[index]!(`{"credential":{"id":"${id}"}}`)

  return { replies, tab, ask, abort, answer, cancels: () => cancels }
}

test('only the main frame of a tab on screen of the browser session reaches macOS', async () => {
  const { replies, tab, ask } = setup()
  const event = tab()
  const refused = async (from: unknown) =>
    assert.equal((await ask(from, 1)).error?.name, 'NotAllowedError')

  await refused({ ...event, sender: { ...event.sender, session: {} } })
  await refused({ ...event, senderFrame: { origin: 'https://example.com' } })
  windowFocused = false
  await refused(event)
  windowFocused = true
  agentTabOffScreen = true
  await refused(event)
  agentTabOffScreen = false
  assert.equal(replies.length, 0)
})

test('one request at a time, and an abort frees the slot at once', async () => {
  const { tab, ask, abort, answer, cancels } = setup()
  const event = tab()
  const first = ask(event, 1)

  assert.match((await ask(tab(), 1)).error!.message, /already pending/)
  abort(tab(), 1)
  assert.equal(cancels(), 0)
  abort(event, 1)
  const second = ask(event, 2)

  assert.equal((await first).error?.name, 'NotAllowedError')
  // The cancelled request's late answer must not finish the new one.
  answer(0, 'old')
  answer(1, 'new')
  assert.deepEqual(await second, { credential: { id: 'new' } })
  assert.equal(cancels(), 1)
})

test('navigating away or closing the tab cancels the request', async () => {
  const { tab, ask, cancels } = setup()

  for (const gone of ['did-navigate', 'destroyed']) {
    const event = tab()
    const request = ask(event, 1)

    event.sender.emit(gone)
    assert.equal((await request).error?.name, 'NotAllowedError')
    assert.equal(event.sender.listenerCount(gone), 0)
  }
  assert.equal(cancels(), 2)
})
