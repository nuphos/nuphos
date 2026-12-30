import '@/routes/agent'

import { expect, test } from 'bun:test'

import { runClaudeCodePreviewChatTurn } from './chat-preview-turn'
import { createAgentRun } from './run-registry'

import {
  buildPendingUserMessage,
  drainPendingUserMessages,
  enqueuePendingUserMessage,
} from '@/lib/agent/pending-messages'
import { OpenAbConnectionLostError } from '@/lib/claude-code-preview/openab-acp-errors'
import { lostBeforePrompt } from '@/lib/claude-code-preview/turn-diagnostics'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useChatPreviewPrepare } from '@/lib/test/doubles/chat-preview-prepare'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useRedis } from '@/lib/test/doubles/redis'

const persisted: unknown[] = []
/** Sessions whose conversation was read, which a move to a fallback agent starts with. */
const read: string[] = []
let failure: unknown
let stop: ReturnType<typeof createAgentRun> | null = null

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useAgentDb({
  isTurnRevoked: () => Promise.resolve(false),
  getConversationBySessionId: (sessionId) => {
    read.push(sessionId)

    return Promise.resolve(null)
  },
  appendTranscriptMessages: (args) => {
    persisted.push(args.messages)

    return Promise.resolve({ isNew: false, count: args.messages.length })
  },
  unstoreRequeuedMessages: () => Promise.resolve(),
})
useChatPreviewPrepare({
  preparePreviewTurn: async () => ({
    memory: null,
    systemPrompt: undefined,
    message: 'fix it',
    freshSessionMessage: () => 'fix it',
    carried: [],
    openPromptSuggestion: () => Promise.resolve(),
    clearActiveTurn: async () => {},
  }),
  carriedUserMessages: () => [],
})
useClaudeCodePreviewRuntime({
  runClaudeCodePreviewPrompt: async () => {
    stop?.abortController.abort()
    throw failure
  },
})

const lost = () => new OpenAbConnectionLostError('the tunnel closed')

const sent = (offlineSince?: string) => ({
  ...buildPendingUserMessage({ renderedText: 'fix it', source: 'app', actorUserId: 'u1' }),
  id: 'user-message',
  ...(offlineSince ? { offlineSince } : {}),
})

async function send(
  sessionId: string,
  { direct, offlineSince }: { direct: boolean; offlineSince?: string },
) {
  const queued = sent(offlineSince)
  const run = createAgentRun('u1', sessionId, `run-${sessionId}`)

  // A send launched from the queue waits there until its agent answers.
  if (!direct) await enqueuePendingUserMessage('u1', sessionId, queued)
  const outcome = await runClaudeCodePreviewChatTurn({
    run,
    sessionId,
    userId: 'u1',
    teamId: 'team-redial',
    messages: [{ id: queued.id, role: 'user', parts: [{ type: 'text', text: 'fix it' }] }],
    origin: 'user',
    firstMessage: 'fix it',
    locale: 'en-US',
    endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'test' },
    queued,
    direct,
  }).then(
    (value) => ({ value, error: undefined }),
    (error: { code?: string; message: string }) => ({ value: undefined, error }),
  )

  return { ...outcome, run }
}

for (const direct of [true, false]) {
  const how = direct ? 'sent just now' : 'launched from the queue'

  test(`a person's message ${how} waits when the connection closes before its prompt`, async () => {
    failure = lostBeforePrompt(lost())
    const sessionId = `redial-${direct}`
    const before = persisted.length
    const { error, run } = await send(sessionId, { direct })

    expect(error?.code).toBe('message_queued')
    expect(persisted).toHaveLength(before)
    expect(run.frames.join('')).not.toContain('turn-interrupted')
    // A redial is no failure of the agent: the conversation is not moved off it.
    expect(read).not.toContain(sessionId)
    expect(await drainPendingUserMessages('u1', sessionId)).toEqual([
      expect.objectContaining({
        id: 'user-message',
        attempts: 1,
        offlineSince: expect.any(String),
      }),
    ])
  })
}

test('the wait is counted from the first try and ends with the offline grace', async () => {
  failure = lostBeforePrompt(lost())
  const recent = new Date(Date.now() - 1000).toISOString()

  await send('redial-again', { direct: false, offlineSince: recent })
  expect(await drainPendingUserMessages('u1', 'redial-again')).toEqual([
    expect.objectContaining({ offlineSince: recent }),
  ])

  const before = persisted.length
  const { error } = await send('redial-gone', {
    direct: true,
    offlineSince: '2026-01-01T00:00:00.000Z',
  })

  expect(error?.message).toContain('closed before it took the message')
  expect(persisted).toHaveLength(before + 1)
  // Past the grace it fails as any turn does, the move to a fallback agent included.
  expect(read).toContain('redial-gone')
  expect(await drainPendingUserMessages('u1', 'redial-gone')).toEqual([])
})

test('a send stopped as its connection closes is not sent later', async () => {
  failure = lostBeforePrompt(lost())
  stop = createAgentRun('u1', 'redial-stopped', 'run-stopped')
  const queued = sent()

  try {
    await runClaudeCodePreviewChatTurn({
      run: stop,
      sessionId: stop.sessionId,
      userId: 'u1',
      teamId: 'team-redial',
      messages: [{ id: queued.id, role: 'user', parts: [{ type: 'text', text: 'fix it' }] }],
      origin: 'user',
      firstMessage: 'fix it',
      locale: 'en-US',
      endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'test' },
      queued,
      direct: true,
    }).catch(() => {})
  } finally {
    stop = null
  }
  expect(await drainPendingUserMessages('u1', 'redial-stopped')).toEqual([])
})

test('a connection lost once the prompt was written is not sent again', async () => {
  // Not marked by lostBeforePrompt: the runtime may have the prompt.
  failure = lost()
  const { error } = await send('redial-written', { direct: true })

  expect(error?.message).toContain('the tunnel closed')
  expect(await drainPendingUserMessages('u1', 'redial-written')).toEqual([])
})
