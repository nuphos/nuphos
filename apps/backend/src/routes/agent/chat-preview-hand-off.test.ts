import '@/routes/agent'

import { expect, test } from 'bun:test'

import { useRedis } from '@/lib/test/doubles/redis'
import { useFakeRuntimeRequests } from '@/lib/test/doubles/runtime-request-store'

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useFakeRuntimeRequests()

const { handleOpenAbPermissionRequest } =
  await import('@/lib/claude-code-preview/openab-permission-bridge')
const { buildPendingUserMessage, enqueuePendingUserMessage } =
  await import('@/lib/agent/pending-messages')
const { hasWaitingMessageFrom } = await import('@/lib/agent/pending-queue')
const { awaitPreviewDecision, registerPreviewWait, supersedePendingAgentPermissions } =
  await import('@/lib/claude-code-preview/decision-waiter')
const { queuedHandOff } = await import('./chat-preview-run')

const request = {
  sessionId: 'openab-session',
  toolCall: { toolCallId: 'tool-1', title: 'echo e2e', rawInput: { command: 'echo e2e' } },
  options: [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ],
}

// A turn launched from the queue asks for approval before its agent has answered.
async function askFromQueuedTurn(sessionId: string, withdraw = false) {
  const queued = buildPendingUserMessage({
    renderedText: 'Run the command again',
    source: 'app',
    actorUserId: 'u1',
  })
  const abort = new AbortController()

  if (!withdraw) await enqueuePendingUserMessage('u1', sessionId, queued)
  const handOff = queuedHandOff(
    { userId: 'u1', sessionId, queued } as never,
    { current: () => ({ abortController: abort }) } as never,
  )
  const frames: Record<string, unknown>[] = []
  const outcome = handleOpenAbPermissionRequest(
    {
      userId: 'u1',
      conversationId: sessionId,
      request,
      emit: (frame) => frames.push(frame),
      handleTool: () => {},
      signal: abort.signal,
      beforeAsk: handOff.take,
    },
    {
      getSessionBypass: async () => false,
      registerWait: registerPreviewWait,
      awaitDecision: (args) => awaitPreviewDecision({ ...args, pollMs: 5 }),
      hasPendingMessages: hasWaitingMessageFrom,
      supersedePermissions: supersedePendingAgentPermissions,
    },
  )
  const settled = await Promise.race([
    outcome.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 100)),
  ])

  abort.abort()
  await outcome

  return { settled, frames }
}

test('a queued turn that asks before its agent answers shows its approval card', async () => {
  const { settled, frames } = await askFromQueuedTurn('conv-hand-off')

  // On main the turn's own send still waited, so the approval was superseded at once.
  expect(settled).toBe(false)
  expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(true)
})

test('a send withdrawn before its agent asks stops the turn without an approval card', async () => {
  const { frames } = await askFromQueuedTurn('conv-withdrawn', true)

  expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(false)
})
