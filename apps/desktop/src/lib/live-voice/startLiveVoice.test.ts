import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { CallRequest } from './startLiveVoice.ts'
import type { FunctionResponse, LiveEvent } from './protocol.ts'

// The call's connection and the agent link are fakes; the request tracking is real.
let respond: (response: FunctionResponse) => void
let onEvent: (event: LiveEvent) => void
const sent: FunctionResponse[][] = []

mock.module('./askNuphos.ts', {
  namedExports: {
    createAskNuphos: (_link: unknown, answer: typeof respond) => {
      respond = answer

      return { ask: () => undefined, cancel: () => undefined, close: () => undefined }
    },
  },
})
mock.module('./liveCall.ts', {
  namedExports: {
    createLiveCall: (options: { onEvent: typeof onEvent }) => {
      onEvent = options.onEvent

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
