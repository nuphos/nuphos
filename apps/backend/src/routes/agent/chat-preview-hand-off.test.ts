import '@/routes/agent'

import { expect, test } from 'bun:test'

import { hasWaitingMessageFrom } from '@/lib/agent/pending-queue'
import { useRedis } from '@/lib/test/doubles/redis'

useRedis({ redisEnabled: () => false })

const { queuedHandOff } = await import('./chat-preview-run')
const { buildPendingUserMessage, enqueuePendingUserMessage } =
  await import('@/lib/agent/pending-messages')

test('a turn asking for approval has taken its own send off the queue first', async () => {
  const queued = buildPendingUserMessage({
    renderedText: 'Run the command again',
    source: 'app',
    actorUserId: 'u1',
  })

  await enqueuePendingUserMessage('u1', 'conv-hand-off', queued)
  const handOff = queuedHandOff(
    { userId: 'u1', sessionId: 'conv-hand-off', queued } as never,
    { current: () => ({ abortController: new AbortController() }) } as never,
  )

  // Its own send must not count as "a message that waits" and supersede the approval it asks for.
  expect(await handOff.take()).toBe(true)
  expect(await hasWaitingMessageFrom('u1', 'conv-hand-off', 'u1')).toBe(false)
})
