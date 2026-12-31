import { expect, test } from 'bun:test'

import { deliverOpenAbSessionUpdate } from './openab-acp-updates'
import { createPreviewAssistantPartAccumulator } from './preview-transcript'
import { parseTurnTiming } from './turn-timing'

import type { PreviewTextMetadata } from './preview-agent-update'

test('native message identity and phase reach prompt callbacks without guessing legacy phases', () => {
  const observed: unknown[][] = []
  const pending = [
    {
      onTextDelta: (...args: unknown[]) => {
        observed.push(args)
      },
    },
  ]
  const emit = (extra: Record<string, unknown>) =>
    deliverOpenAbSessionUpdate({
      cancelledSessions: new Set(),
      pending,
      notify: () => {},
      params: {
        sessionId: 'session',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'hello' },
          ...extra,
        },
      },
    })

  emit({ messageId: 'progress', _meta: { codex: { phase: 'commentary' } } })
  emit({ messageId: 'answer', _meta: { codex: { phase: 'final_answer' } } })
  emit({ _meta: { codex: { phase: 'unknown' } } })
  expect(observed).toEqual([
    ['hello', { messageId: 'progress', phase: 'commentary' }],
    ['hello', { messageId: 'answer', phase: 'final_answer' }],
    ['hello'],
  ])
})

test('adjacent native chunks retain message boundaries and phase', () => {
  const parts = createPreviewAssistantPartAccumulator()

  expect(parts.appendText('Checking ', { messageId: 'p', phase: 'commentary' })).toBe(true)
  expect(parts.appendText('the source.', { messageId: 'p', phase: 'commentary' })).toBe(false)
  expect(parts.appendText('Done.', { messageId: 'f', phase: 'final_answer' })).toBe(true)
  const expected: ({ type: 'text'; text: string } & PreviewTextMetadata)[] = [
    { type: 'text', text: 'Checking the source.', messageId: 'p', phase: 'commentary' },
    { type: 'text', text: 'Done.', messageId: 'f', phase: 'final_answer' },
  ]

  expect(parts.materialize([])).toEqual(expected)
})

test('a phase change starts a new part and a following legacy chunk resets metadata', () => {
  const parts = createPreviewAssistantPartAccumulator()

  parts.appendText('Checking', { messageId: 'same', phase: 'commentary' })
  expect(parts.appendText('Answer', { messageId: 'same', phase: 'final_answer' })).toBe(true)
  expect(parts.appendText('Legacy')).toBe(true)
  expect(parts.appendText(' continuation')).toBe(false)
  const values = parts.materialize([]) as ({ type: string; text: string } & PreviewTextMetadata)[]

  expect(values.map((part) => part.phase)).toEqual(['commentary', 'final_answer', undefined])
  expect(values.map((part) => part.text)).toEqual(['Checking', 'Answer', 'Legacy continuation'])
})

test('a turn_usage update reaches the prompt sink as one agent update, with its quota and stop reason', () => {
  const updates: unknown[] = []
  const usage = { inputTokens: 1000, outputTokens: 200 }
  const quota = { model_usage: [{ model: 'claude-opus-5-5', token_count: { totalTokens: 1200 } }] }

  deliverOpenAbSessionUpdate({
    cancelledSessions: new Set(),
    pending: [
      {
        onAgentUpdate: (update) => {
          updates.push(update)
        },
      },
    ],
    notify: () => {},
    params: {
      sessionId: 'session',
      update: { sessionUpdate: 'turn_usage', usage, quota, stopReason: 'end_turn' },
    },
  })

  expect(updates).toEqual([{ kind: 'turn-usage', usage, quota, stopReason: 'end_turn' }])
})

test('a turn_usage update with no usage object is ignored', () => {
  const updates: unknown[] = []

  deliverOpenAbSessionUpdate({
    cancelledSessions: new Set(),
    pending: [
      {
        onAgentUpdate: (update) => {
          updates.push(update)
        },
      },
    ],
    notify: () => {},
    params: { sessionId: 'session', update: { sessionUpdate: 'turn_usage' } },
  })

  expect(updates).toEqual([])
})

test("the shim's turn timing reaches the prompt sink with only the fields it defines", () => {
  const updates: unknown[] = []
  const notified: unknown[] = []
  const deliver = (pending: { onAgentUpdate: (update: unknown) => void }[]) =>
    deliverOpenAbSessionUpdate({
      cancelledSessions: new Set(),
      pending,
      notify: (_id, update) => {
        notified.push(update)
      },
      params: {
        sessionId: 'session',
        update: {
          sessionUpdate: 'session_info_update',
          _meta: {
            'ai.nuphos/turnTiming': {
              phase: 'end',
              model: 'openrouter/model-b',
              promptToFirstEventMs: 1200,
              promptToFirstToolCallMs: 1300,
              promptToFirstToolRunningMs: 56_900,
              turnMs: 61_000,
              retries: 2,
              retryMessage: 'Rate limited',
              error: { name: 'APIError', statusCode: 429, token: 'never kept' },
              prompt: 'never kept',
            },
          },
        },
      },
    })

  deliver([
    {
      onAgentUpdate: (update) => {
        updates.push(update)
      },
    },
  ])
  deliver([])

  expect(updates).toEqual([
    {
      kind: 'turn-timing',
      timing: {
        phase: 'end',
        model: 'openrouter/model-b',
        promptToFirstEventMs: 1200,
        promptToFirstToolCallMs: 1300,
        promptToFirstToolRunningMs: 56_900,
        turnMs: 61_000,
        retries: 2,
        retryMessage: 'Rate limited',
        error: { name: 'APIError', statusCode: 429 },
      },
    },
  ])
  expect(notified).toEqual([])
})

test('turn timing text is masked before it is cut', () => {
  // Fictional token, placed across the point where the text is cut.
  const token = ['ghp', 'Zq7rT2mK9wX4pL8vB3nDZq7rT2mK9wX4pL8v'].join('_')
  const long = `${'x '.repeat(90)}${token} tail`
  const timing = parseTurnTiming({
    'ai.nuphos/turnTiming': { phase: 'end', retryMessage: long, error: { message: long } },
  })

  expect(JSON.stringify(timing)).not.toContain('ghp_Zq')
})
