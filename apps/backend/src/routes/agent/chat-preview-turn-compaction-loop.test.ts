import '@/routes/agent'

import { expect, test } from 'bun:test'

import { runClaudeCodePreviewChatTurn } from './chat-preview-turn'
import { createAgentRun } from './run-registry'

import { OpenAbRpcError } from '@/lib/claude-code-preview/openab-acp-errors'
import { COMPACTION_THRASH_MESSAGE } from '@/lib/claude-code-preview/plain-failure'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useChatPreviewPrepare } from '@/lib/test/doubles/chat-preview-prepare'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useRedis } from '@/lib/test/doubles/redis'

// Claude Code's whole notice, which its adapter streams as the answer's last text and then fails with.
const NOTICE =
  'Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row. The CLAUDE_CODE_AUTO_COMPACT_WINDOW variable, set in the environment that Claude Code started in, limits the context to 200K tokens. If your model accepts more tokens, raise the value and restart Claude Code. Otherwise, a file or tool output is likely too large: try reading in smaller chunks, or use /clear to start fresh.'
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
    message: 'how many services use func-runtime-node20:latest',
    freshSessionMessage: () => 'how many services use func-runtime-node20:latest',
    carried: [],
    openPromptSuggestion: () => Promise.resolve(),
    clearActiveTurn: async () => {},
  }),
  carriedUserMessages: () => [],
})
useClaudeCodePreviewRuntime({
  runClaudeCodePreviewPrompt: async (args) => {
    args.onTextDelta('Reading the logs. ')
    args.onTextDelta(NOTICE)
    throw new OpenAbRpcError(
      `**Internal Error** (code: -32603)\nInternal error: ${NOTICE}\n> {"errorKind":"invalid_request"}`,
      -32603,
    )
  },
})

test("a compaction loop's streamed notice is not stored in the answer", async () => {
  const run = createAgentRun('user-thrash', 'session-thrash', 'run-thrash')

  await expect(
    runClaudeCodePreviewChatTurn({
      run,
      sessionId: run.sessionId,
      userId: run.userId,
      teamId: 'team-thrash',
      messages: [{ id: 'user-message', role: 'user', parts: [{ type: 'text', text: 'ask' }] }],
      origin: 'user' as const,
      firstMessage: 'ask',
      locale: 'en',
      endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'test', provider: 'claude-code' },
    }),
  ).rejects.toBeInstanceOf(OpenAbRpcError)

  expect(persisted.at(-1)!.messages.at(-1)!.parts).toEqual([
    expect.objectContaining({ type: 'text', text: 'Reading the logs. ' }),
    expect.objectContaining({
      type: 'turn-interrupted',
      reason: 'error',
      message: COMPACTION_THRASH_MESSAGE,
    }),
  ])
})
