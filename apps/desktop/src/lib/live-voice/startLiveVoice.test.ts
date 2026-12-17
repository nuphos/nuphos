import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { OpenSocket } from './liveCall.ts'
import type { CallRequest } from './startLiveVoice.ts'
import type { FunctionResponse, LiveEvent } from './protocol.ts'

// The call's connection and the agent link are fakes; the request tracking is real.
let respond: (response: FunctionResponse) => void
let onEvent: (event: LiveEvent) => void
let openSocket: OpenSocket
let bridgeUsed: 'task' | 'channel' | undefined
const sent: FunctionResponse[][] = []

mock.module('./askNuphos.ts', {
  namedExports: {
    createAskNuphos: (_link: unknown, answer: typeof respond) => {
      bridgeUsed = 'task'
      respond = answer

      return { ask: () => undefined, cancel: () => undefined, close: () => undefined }
    },
  },
})
mock.module('./channelAskNuphos.ts', {
  namedExports: {
    CHANNEL_TAIL_LIMIT: 50,
    createChannelAskNuphos: (_link: unknown, answer: typeof respond) => {
      bridgeUsed = 'channel'
      respond = answer

      return { ask: () => undefined, cancel: () => undefined, close: () => undefined }
    },
  },
})
mock.module('./liveCall.ts', {
  namedExports: {
    createLiveCall: (options: { onEvent: typeof onEvent; openSocket: OpenSocket }) => {
      onEvent = options.onEvent
      openSocket = options.openSocket

      return { sendToolResponse: (responses: FunctionResponse[]) => sent.push(responses) }
    },
  },
})
mock.module('./audioEngine.ts', {
  namedExports: {
    startLiveAudio: () => Promise.resolve({ play: () => undefined, close: () => undefined }),
  },
})
mock.module('../../api.ts', { namedExports: { api: {} } })
mock.module('../agentInputRequests.ts', { namedExports: { openInputRequests: () => [] } })

const { startLiveVoice } = await import('./startLiveVoice.ts')

test("a question stays on its request when the agent's turn then ends", async () => {
  const requests: CallRequest[] = []

  await startLiveVoice({
    teamId: 'team',
    sessionId: 'session',
    onRequest: (request) => requests.push(request),
  })
  assert.equal(bridgeUsed, 'task')
  onEvent({
    type: 'toolCall',
    calls: [{ id: 'f1', name: 'ask_nuphos', args: { request: 'Deploy the preview' } }],
  })
  respond({ id: 'f1', name: 'ask_nuphos', response: { needs_input: 'Which branch?' } })
  // Asking ends the agent's turn, and its final reply follows for the same call.
  respond({ id: 'f1', name: 'ask_nuphos', response: { result: 'Which branch?' } })

  assert.deepEqual(
    requests.map(({ status, question }) => ({ status, question })),
    [
      { status: 'working', question: undefined },
      { status: 'question', question: 'Which branch?' },
    ],
  )
  assert.equal(sent.length, 2)
})

test('a 1:1 Bot chat uses the channel bridge', async () => {
  await startLiveVoice({
    teamId: 'team',
    sessionId: 'channel-1',
    bot: { botId: 'bot-1', questionsSessionId: 'bot-1' },
  })
  assert.equal(bridgeUsed, 'channel')
})

test('a closed socket logs its close code and reason, never the token URL', async () => {
  const sockets: { onclose?: (event: { code: number; reason: string }) => void }[] = []

  mock.method(globalThis, 'WebSocket', function () {
    const socket = {}

    sockets.push(socket)

    return socket
  })
  const warn = mock.method(console, 'warn', () => undefined)
  let closed = false

  await startLiveVoice({ teamId: 'team', sessionId: 'session' })
  openSocket('wss://live.example/ws?access_token=secret', {
    open: () => undefined,
    message: () => undefined,
    close: () => {
      closed = true
    },
  })
  sockets[0]?.onclose?.({ code: 1008, reason: 'model not found' })

  assert.equal(closed, true)
  assert.deepEqual(warn.mock.calls[0]?.arguments, [
    '[live-voice] socket closed',
    { code: 1008, reason: 'model not found' },
  ])
  mock.restoreAll()
})
