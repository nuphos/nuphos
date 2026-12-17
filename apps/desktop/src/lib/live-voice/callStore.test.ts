import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'

import type { CallBot } from './callStore.ts'
import type { LiveCallEnd, LiveCallState } from './liveCall.ts'

type Options = {
  sessionId: string
  bot?: CallBot
  onState(state: LiveCallState, end?: LiveCallEnd): void
}

/** One startLiveVoice: the test opens the microphone, or refuses it, when it likes. */
type Started = {
  options: Options
  hungUp: boolean
  open(): Promise<void>
  refuse(error: unknown): Promise<void>
}

const started: Started[] = []
let closing: (() => void) | undefined
const settle = () => new Promise((resolve) => setImmediate(resolve))

mock.module('./startLiveVoice.ts', {
  namedExports: {
    startLiveVoice: (options: Options) =>
      new Promise((resolve, reject) => {
        const one: Started = {
          options,
          hungUp: false,
          open: async () => {
            resolve({
              // As liveCall does: hanging up ends the call, and says so.
              hangUp: () => {
                one.hungUp = true
                options.onState('ended', { reason: 'hangup' })
              },
              setMuted: () => undefined,
              levels: () => ({ input: 0, output: 0 }),
            })
            await settle()
          },
          refuse: async (error) => {
            reject(error)
            await settle()
          },
        }

        started.push(one)
      }),
  },
})
mock.module('../query/client.ts', {
  namedExports: { queryClient: { invalidateQueries: () => Promise.resolve() } },
})
mock.module('../../components/channels/useChannel.ts', {
  namedExports: { refreshChannel: () => Promise.resolve() },
})
mock.module('react', {
  namedExports: {
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  },
})
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    api: {
      onWindowClosing: (listener: () => void) => {
        closing = listener

        return () => undefined
      },
    },
  },
})

const {
  captureCallBaseline,
  dismissCall,
  hangUpCall,
  keepCallMessageVisible,
  startCall,
  useLiveCall,
} = await import('./callStore.ts')

const call = (sessionId: string) => startCall({ teamId: 't', sessionId, name: sessionId })

beforeEach(() => {
  hangUpCall()
  dismissCall()
  started.length = 0
})

afterEach(() => {
  hangUpCall()
  dismissCall()
})

test('a call replaced while open hangs up, and its late news changes nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  void call('a')
  const [a] = started

  await a.open()
  a.options.onState('live')
  void call('b')
  const [, b] = started

  assert.ok(a.hungUp)
  assert.equal(useLiveCall()?.sessionId, 'b')
  await b.open()
  b.options.onState('live')
  b.options.onState('reconnecting')
  // The old call's news comes in after the new one began to reconnect.
  a.options.onState('ended', { reason: 'failed' })
  t.mock.timers.tick(2_000)
  assert.equal(useLiveCall()?.phase, 'reconnecting')
  assert.equal(useLiveCall()?.end, undefined)
})

test('a call replaced or hung up while the microphone opens ends once it is open', async () => {
  void call('a')
  void call('b')
  const [a, b] = started

  assert.equal(useLiveCall()?.sessionId, 'b')
  await a.open()
  assert.ok(a.hungUp)
  assert.equal(useLiveCall()?.phase, 'connecting')

  hangUpCall()
  assert.equal(useLiveCall()?.end?.reason, 'hangup')
  await b.open()
  assert.ok(b.hungUp)
})

test('closing the window hangs up', async () => {
  void call('a')
  await started[0].open()
  started[0].options.onState('live')
  closing?.()
  assert.ok(started[0].hungUp)
  assert.equal(useLiveCall()?.end?.reason, 'hangup')
})

test('a hung-up call leaves the bar after a while; other endings stay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  void call('a')
  await started[0].open()
  started[0].options.onState('ended', { reason: 'minutes' })
  t.mock.timers.tick(60_000)
  assert.equal(useLiveCall()?.end?.reason, 'minutes')

  void call('b')
  await started[1].open()
  hangUpCall()
  t.mock.timers.tick(7_999)
  assert.equal(useLiveCall()?.end?.reason, 'hangup')
  t.mock.timers.tick(1)
  assert.equal(useLiveCall(), null)
})

test('only a microphone refusal reads as one', async () => {
  void call('a')
  await started[0].refuse(new DOMException('denied', 'NotAllowedError'))
  assert.equal(useLiveCall()?.end?.reason, 'microphone')

  void call('b')
  await started[1].refuse(new Error('AudioWorklet failed to load'))
  assert.equal(useLiveCall()?.end?.reason, 'failed')
})

test('preserves Bot call metadata on the snapshot and forwards it to startLiveVoice', async () => {
  const bot: CallBot = {
    botId: 'bot-1',
    questionsSessionId: 'bot-1',
    face: { id: 'bot-1', name: 'Ops helper', agent: { avatar: '03', provider: 'claude' } },
  }

  void startCall({ teamId: 't', sessionId: 'chat-1', name: 'Ops helper', bot })
  assert.deepEqual(useLiveCall()?.bot, bot)
  assert.deepEqual(started[0]?.options.bot, bot)
  await started[0].open()
  hangUpCall()
})

test('captures pre-call baseline message ids once per open call and resets on a new call', async () => {
  void call('chat-1')
  assert.equal(useLiveCall()?.baselineMessageIds, undefined)

  // Ignores captures for another session.
  captureCallBaseline('chat-2', ['other'])
  assert.equal(useLiveCall()?.baselineMessageIds, undefined)

  // Captures once and refuses later overwrites during the same call.
  captureCallBaseline('chat-1', ['h1', 'h2'])
  assert.deepEqual([...(useLiveCall()?.baselineMessageIds ?? [])], ['h1', 'h2'])
  captureCallBaseline('chat-1', ['h1', 'h2', 'v1'])
  assert.deepEqual([...(useLiveCall()?.baselineMessageIds ?? [])], ['h1', 'h2'])

  await started[0].open()
  hangUpCall()

  // A new call starts with a fresh baseline.
  void call('chat-1')
  assert.equal(useLiveCall()?.baselineMessageIds, undefined)
  captureCallBaseline('chat-1', ['h1', 'h2', 'v1', 'v2'])
  assert.deepEqual([...(useLiveCall()?.baselineMessageIds ?? [])], ['h1', 'h2', 'v1', 'v2'])
  await started[1].open()
  hangUpCall()
})

test('keeps typed messages visible during an open call without mutating pre-call baseline', async () => {
  void call('chat-1')

  // Typed before baseline is captured: tracked in typedMessageIds without setting baseline.
  keepCallMessageVisible('chat-2', 'other-typed')
  keepCallMessageVisible('chat-1', 'typed-early')
  assert.equal(useLiveCall()?.baselineMessageIds, undefined)
  assert.deepEqual([...(useLiveCall()?.typedMessageIds ?? [])], ['typed-early'])

  captureCallBaseline('chat-1', ['h1'])
  assert.deepEqual([...(useLiveCall()?.baselineMessageIds ?? [])], ['h1'])
  assert.deepEqual([...(useLiveCall()?.typedMessageIds ?? [])], ['typed-early'])

  // Typed after baseline is captured: added to typedMessageIds while baseline stays untouched.
  keepCallMessageVisible('chat-1', 'typed-mid-call')
  assert.deepEqual([...(useLiveCall()?.baselineMessageIds ?? [])], ['h1'])
  assert.deepEqual([...(useLiveCall()?.typedMessageIds ?? [])], ['typed-early', 'typed-mid-call'])

  await started[0].open()
  hangUpCall()

  // Ignored once the call has ended.
  keepCallMessageVisible('chat-1', 'typed-after-end')
  assert.equal(useLiveCall()?.typedMessageIds?.has('typed-after-end'), false)
})
