// A turn that moved to a new stream when its card was answered owns its own
// failure: that run must be counted as failed, not completed.
import '@/routes/agent'

import { expect, spyOn, test } from 'bun:test'

import { useChatPreviewFinish } from '@/lib/test/doubles/chat-preview-finish'
import { useChatPreviewPrepare } from '@/lib/test/doubles/chat-preview-prepare'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useDb } from '@/lib/test/doubles/db'
import { useRedis } from '@/lib/test/doubles/redis'
import { useFakeRuntimeRequests } from '@/lib/test/doubles/runtime-request-store'
import * as metricsModule from '@/otel/metrics'

import type { AgentRun } from './types'
import type { OpenAbPermissionHandler } from '@/lib/claude-code-preview/openab-acp-session'
import type { UIMessage } from 'ai'

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useDb({
  db: () => ({ collection: () => ({ findOne: async () => null, updateOne: async () => ({}) }) }),
})

const USER = 'user-failed-handoff'
const SESSION = 'conv-failed-handoff'

let ask: OpenAbPermissionHandler

useChatPreviewPrepare({
  preparePreviewTurn: () =>
    Promise.resolve({
      memory: null,
      systemPrompt: undefined,
      message: 'first prompt',
      freshSessionMessage: () => 'first prompt',
      carried: [],
      openPromptSuggestion: () => Promise.resolve(),
      clearActiveTurn: () => Promise.resolve(),
    }),
  carriedUserMessages: () => [],
})
useClaudeCodePreviewRuntime({
  runClaudeCodePreviewPrompt: async (args) => {
    ask = args.onPermissionRequest!
    const outcome = ask({
      sessionId: 'openab-session',
      toolCall: { toolCallId: 'tool-a', title: 'bash' },
      options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
    })

    await answerCard()
    await outcome
    throw new Error('runtime broke after the card')
  },
})
useChatPreviewFinish({
  finishPreviewTurn: () => Promise.resolve(),
  persistInterruptedPreviewTurn: () => Promise.resolve(),
})

const { listPendingPreviewWaits, resolvePreviewDecision } =
  await import('@/lib/claude-code-preview/decision-waiter')
const { runClaudeCodePreviewChatTurn } = await import('./chat-preview-turn')
const { createAgentRun } = await import('./run-registry')

async function answerCard(): Promise<void> {
  const deadline = Date.now() + 5_000

  while ((await listPendingPreviewWaits(USER, SESSION)).length === 0) {
    if (Date.now() > deadline) throw new Error('no card')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const [wait] = await listPendingPreviewWaits(USER, SESSION)

  await resolvePreviewDecision({
    userId: USER,
    sessionId: SESSION,
    waitId: wait!.waitId,
    payload: { decision: 'approved' },
    streamId: 'stream-answered',
  })
}

test('counts a turn that fails after its card is answered as failed', async () => {
  const outcomes: unknown[] = []
  const base = metricsModule.metricsRegistry()
  const spy = spyOn(metricsModule, 'metricsRegistry').mockReturnValue({
    ...base,
    agentRunOutcomes: {
      add: (_value: number, attrs?: Record<string, unknown>) => outcomes.push(attrs?.outcome),
    },
  })
  let continuation: AgentRun | undefined

  try {
    await runClaudeCodePreviewChatTurn({
      run: createAgentRun(USER, SESSION, 'stream-original'),
      sessionId: SESSION,
      teamId: 'team-1',
      userId: USER,
      messages: [
        { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'deploy' }] },
      ] as UIMessage[],
      origin: 'user' as const,
      firstMessage: 'deploy',
      locale: 'en-US',
      endpoint: { url: 'ws://openab.invalid/acp', authKey: 'k' },
      onRunHandoff: (next) => {
        continuation = next
      },
    })
  } finally {
    spy.mockRestore()
  }

  expect(continuation?.frames.some((frame) => frame.includes('"type":"error"'))).toBe(true)
  // The original run parked on the card; the continuation is the one that failed.
  expect(outcomes).toEqual(['completed', 'failed'])
})

useFakeRuntimeRequests()
