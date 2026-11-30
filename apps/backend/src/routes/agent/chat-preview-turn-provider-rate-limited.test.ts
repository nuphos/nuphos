import '@/routes/agent'

import { expect, test } from 'bun:test'

import { runClaudeCodePreviewChatTurn } from './chat-preview-turn'
import { createAgentRun } from './run-registry'

import { CodexTurnFailedError } from '@/lib/claude-code-preview/codex-turn-failure'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useChatPreviewPrepare } from '@/lib/test/doubles/chat-preview-prepare'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useRedis } from '@/lib/test/doubles/redis'

/** Codex's own 429, as the pinned adapter reports it: the turn's last text chunk. */
const NOTICE = 'exceeded retry limit, last status: 429 Too Many Requests\n\n'
const persisted: { messages: { role: string; parts: unknown[] }[] }[] = []

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useAgentDb({
  appendTranscriptMessages: (args) => {
    persisted.push({ messages: args.messages })

    return Promise.resolve({ isNew: false, count: args.messages.length })
  },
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
  runClaudeCodePreviewPrompt: async (args) => {
    args.onTextDelta(NOTICE)
    throw new CodexTurnFailedError(NOTICE)
  },
})

// A turn whose only text is the adapter's own failure notice answered nothing, so it is the
// one to send again — reading `acc.text` as an answer would record it and drop the message (#5115).
test('a Codex turn refused with 429 and nothing but the notice waits, and is not recorded', async () => {
  const run = createAgentRun('user-rate-limited', 'session-rate-limited', 'run-codex-429')
  const before = persisted.length

  await expect(
    runClaudeCodePreviewChatTurn({
      run,
      sessionId: run.sessionId,
      userId: run.userId,
      teamId: 'team-rate-limited',
      messages: [{ id: 'user-message', role: 'user', parts: [{ type: 'text', text: 'fix it' }] }],
      origin: 'user' as const,
      firstMessage: 'fix it',
      locale: 'en-US',
      clientResendsRefusal: true,
      endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'test', provider: 'codex' },
    }),
  ).rejects.toThrow('429')
  expect(persisted).toHaveLength(before)
  expect(run.frames.join('')).not.toContain('turn-interrupted')
})
