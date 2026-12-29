import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'

import {
  formatAgentHttpError,
  formatAgentLocalError,
  formatAgentSseError,
} from '../../../electron/agent/stream-errors.ts'

import { SPOKEN_CHARS, createAskNuphos, spoken } from './askNuphos.ts'

import type { AgentInputRequest } from '../../api/agent-types.ts'
import type { AgentLink } from './askNuphos.ts'
import type { FunctionResponse } from './protocol.ts'

const ASK = { id: 'f1', name: 'ask_nuphos', args: { request: 'Are the pods healthy?' } }

/** The conversation's agent: records the messages it gets and streams what a test pushes. */
function fakeAgent() {
  let listener: ((streamId: string, event: unknown) => void) | undefined
  const agent = {
    started: [] as { streamId: string; text: string }[],
    questions: [] as AgentInputRequest[],
    startError: undefined as Error | undefined,
    unsubscribed: false,
    push: (event: unknown, streamId = 's1') => listener?.(streamId, event),
    sse: (data: Record<string, unknown>, streamId = 's1') =>
      agent.push({ type: 'sse', data }, streamId),
    link: {
      start: (streamId, text) => {
        agent.started.push({ streamId, text })

        return agent.startError ? Promise.reject(agent.startError) : Promise.resolve()
      },
      onEvent: (next) => {
        listener = next

        return () => {
          agent.unsubscribed = true
        }
      },
      openQuestions: () => Promise.resolve(agent.questions),
    } satisfies AgentLink,
  }

  return agent
}

function setup() {
  const agent = fakeAgent()
  const responses: FunctionResponse[] = []
  let ids = 0
  const bridge = createAskNuphos(
    agent.link,
    (response) => responses.push(response),
    () => `s${String(++ids)}`,
  )

  return { agent, responses, bridge }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
})

afterEach(() => {
  mock.timers.reset()
})

test('the request goes to the conversation and the agent’s last words come back once its turn ends', async () => {
  const { agent, responses, bridge } = setup()

  bridge.ask([ASK])
  assert.deepEqual(agent.started, [{ streamId: 's1', text: 'Are the pods healthy?' }])
  agent.sse({ type: 'text-delta', delta: 'Let me check. ' })
  agent.sse({ type: 'tool-input-start', toolCallId: 't1', toolName: 'bash' })
  agent.sse({ type: 'tool-output-available', toolCallId: 't1' })
  agent.sse({ type: 'text-delta', delta: 'All **12 pods** are ' })
  agent.sse({ type: 'text-delta', textDelta: 'running.' })
  agent.push({ type: 'sse', data: { type: 'text-delta', delta: 'other' } }, 'elsewhere')
  agent.sse({ type: 'atlas-turn-complete' })
  assert.deepEqual(responses, [])
  agent.push({ type: 'end' })
  await settle()
  assert.deepEqual(responses, [
    {
      id: 'f1',
      name: 'ask_nuphos',
      response: { result: 'All 12 pods are running.', details: 'The full answer is in the chat.' },
      scheduling: 'WHEN_IDLE',
    },
  ])
  // Events after the end belong to nothing.
  agent.push({ type: 'end' })
  await settle()
  assert.equal(responses.length, 1)
})

test('an answer given before a last tool call is still the one told', async () => {
  const { agent, responses, bridge } = setup()

  bridge.ask([ASK])
  agent.sse({ type: 'text-delta', delta: 'Everything is healthy.' })
  agent.sse({ type: 'tool-input-start', toolCallId: 't1', toolName: 'save_memory' })
  agent.sse({ type: 'atlas-turn-complete' })
  agent.push({ type: 'end' })
  await settle()
  assert.equal(responses[0]?.response.result, 'Everything is healthy.')
})

test('a question the agent opens is told at once, and the call stays open for the answer', async () => {
  const { agent, responses, bridge } = setup()

  bridge.ask([ASK])
  // As a runtime reports it: only as available, under its own call id, with the question's id in the result.
  agent.sse({
    type: 'tool-input-available',
    toolCallId: 'toolu_1',
    toolName: 'mcp__nuphos-tools__request_user_decision',
  })
  agent.sse({ type: 'tool-output-available', toolCallId: 'toolu_1', output: { requestId: 'q1' } })
  agent.questions = [
    {
      id: 'q1',
      category: 'approval',
      question: 'Restart the deployment?',
      options: ['Restart', 'Leave it'],
      askedAt: '2026-12-14T10:00:00Z',
      status: 'open',
    },
  ]
  agent.sse({ type: 'text-delta', delta: 'I need your approval first.' })
  agent.sse({ type: 'atlas-turn-complete' })
  agent.push({ type: 'end' })
  await settle()
  // The answer waits until the question has been told.
  assert.deepEqual(responses, [])
  mock.timers.tick(1_000)
  await settle()
  assert.deepEqual(
    responses.map(({ response, willContinue }) => [response, willContinue]),
    [
      [
        {
          needs_input: 'Restart the deployment?',
          options: ['Restart', 'Leave it'],
          details: 'The question is waiting in the chat.',
        },
        true,
      ],
      [
        { result: 'I need your approval first.', details: 'The full answer is in the chat.' },
        undefined,
      ],
    ],
  )
})

test('a turn that stops, fails or never starts answers with an error', async () => {
  const { agent, responses, bridge } = setup()

  bridge.ask([ASK, { ...ASK, id: 'f2' }, { ...ASK, id: 'f3' }])
  agent.sse({ type: 'atlas-turn-paused', reason: 'output-budget' })
  agent.push({ type: 'end' })
  agent.push({ type: 'error', error: 'offline' }, 's2')
  agent.push({ type: 'end' }, 's3')
  await settle()
  assert.deepEqual(
    responses.map(({ id, response }) => [id, response.error]),
    [
      ['f1', 'The agent stopped: output-budget.'],
      ['f2', 'offline'],
      ['f3', "The agent's turn ended before it finished."],
    ],
  )

  const failing = setup()

  failing.agent.startError = new Error('Runtime is offline')
  failing.bridge.ask([ASK])
  await settle()
  assert.deepEqual(failing.responses[0]?.response, { error: 'Runtime is offline' })
})

// What an error says, and what the voice model is told of it. All values are invented.
const TOLD = [
  [
    'cannot read /Users/jane.doe/plan.txt for jane.doe@example.com, token=made-up-value',
    'cannot read [redacted_path] for [redacted_email], token=[redacted]',
  ],
  ['The cluster did not answer in 30 seconds', 'The cluster did not answer in 30 seconds'],
]
/** The whole response the call hands to the voice model. */
const failed = (id: string, error: string): FunctionResponse => ({
  id,
  name: 'ask_nuphos',
  response: { error },
  scheduling: 'WHEN_IDLE',
})

test('a failed turn tells the reason without the path, email or key in it', async () => {
  for (const [raw, told] of TOLD) {
    const { agent, responses, bridge } = setup()

    bridge.ask([ASK, { ...ASK, id: 'f2' }])
    agent.push({ type: 'error', error: raw })
    agent.sse({ type: 'error', errorText: raw }, 's2')
    agent.push({ type: 'end' }, 's2')
    await settle()
    assert.deepEqual(responses, [failed('f1', told), failed('f2', told)])
  }
})

test('a turn that never starts tells the reason without the path, email or key in it', async () => {
  for (const [raw, told] of TOLD) {
    const { agent, responses, bridge } = setup()

    agent.startError = new Error(raw, { cause: new Error(raw) })
    bridge.ask([ASK])
    await settle()
    assert.deepEqual(responses, [failed('f1', told)])
  }
})

test('a turn that never starts for no given reason says only that it failed', async () => {
  const context = { phase: 'request', streamId: 's1', sessionId: 'conv-1' }

  for (const raw of ['', formatAgentLocalError('', context)]) {
    const { agent, responses, bridge } = setup()

    agent.startError = new Error(raw)
    bridge.ask([ASK])
    await settle()
    assert.deepEqual(responses, [failed('f1', 'The request failed.')])
  }
})

test('a failed turn tells the reason without the diagnostics after it', async () => {
  const context = { phase: 'sse_error_frame', streamId: 's1', sessionId: 'conv-1' }
  const details = { attempt: 'made-up-detail' }
  const reason = 'The model is overloaded.\nTry again in a minute.'
  const cases = [
    [
      formatAgentSseError(
        { errorText: reason, requestId: 'req-1', upstreamStatus: 529, details },
        context,
      ),
      `Agent stream failed.\n${reason}`,
    ],
    [
      formatAgentSseError({ errorText: reason, upstreamStatus: 529 }, context),
      `Agent stream failed.\n${reason}`,
    ],
    [
      formatAgentHttpError(
        { status: 503, statusText: '', message: reason, requestId: 'req-1', details },
        context,
      ),
      `Agent chat request failed (HTTP 503).\n${reason}`,
    ],
    [formatAgentLocalError('Runtime is offline', context), 'Runtime is offline'],
    [formatAgentLocalError('', context), 'The request failed.'],
    ['The flag context=staging is unknown', 'The flag context=staging is unknown'],
  ]

  for (const [raw, told] of cases) {
    const { agent, responses, bridge } = setup()

    bridge.ask([ASK])
    agent.push({ type: 'error', error: raw })
    await settle()
    assert.deepEqual(responses, [failed('f1', told)])
  }
})

test('a busy conversation queues the request and says so', async () => {
  const { agent, responses, bridge } = setup()

  bridge.ask([ASK])
  agent.push({ type: 'queued' })
  agent.push({ type: 'end' })
  await settle()
  assert.equal(responses.length, 1)
  assert.match(String(responses[0]?.response.result), /runs after it/)
})

test('other functions and empty requests are refused without reaching the agent', () => {
  const { agent, responses, bridge } = setup()

  bridge.ask([
    { id: 'x', name: 'delete_everything', args: {} },
    { id: 'y', name: 'ask_nuphos', args: { request: '  ' } },
  ])
  assert.deepEqual(agent.started, [])
  assert.deepEqual(
    responses.map(({ id, response }) => [id, response]),
    [
      ['x', { error: 'Unknown request.' }],
      ['y', { error: 'Unknown request.' }],
    ],
  )
})

test('a cancelled call still runs in the conversation but is not answered', async () => {
  const { agent, responses, bridge } = setup()

  bridge.ask([ASK])
  bridge.cancel(['f1'])
  agent.sse({ type: 'atlas-turn-complete' })
  agent.push({ type: 'end' })
  await settle()
  assert.equal(agent.started.length, 1)
  assert.deepEqual(responses, [])
})

test('closing stops listening to the conversation', () => {
  const { agent, bridge } = setup()

  bridge.close()
  assert.equal(agent.unsubscribed, true)
})

test('markdown is read as plain speech, with code left to the chat', () => {
  assert.equal(
    spoken(
      [
        '## Status',
        '- **api** is [healthy](https://example.com)',
        '> note',
        '| Pod | State |',
        '| --- | --- |',
        '| web | `Running` |',
        '```sh\nkubectl get pods\n```',
        'Done.',
      ].join('\n'),
    ),
    'Status api is healthy note Pod State web Running (code in the chat) Done.',
  )
})

test('a long answer is cut at a sentence', () => {
  const sentence = 'The cluster is healthy and every node reports ready. '
  const text = spoken(sentence.repeat(100))

  assert.ok(text.length <= SPOKEN_CHARS + 2)
  assert.ok(text.endsWith('ready. …'))
})
