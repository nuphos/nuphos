import '@/routes/agent'

import { expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRedis } from '@/lib/test/doubles/redis'

import type { LostPrompt } from '@/lib/agent/lost-turn'

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useAgentDb({ unstoreRequeuedMessages: async () => {} })

const { buildPendingUserMessage, enqueuePendingUserMessage } =
  await import('@/lib/agent/pending-messages')
const { listPendingUserMessages } = await import('@/lib/agent/pending-queue')
const { previewHandOff } = await import('./chat-preview-lost')

/** A turn whose connection dropped: what is queued at each step. */
async function drop(sessionId: string, from: 'queue' | 'taken-back' | 'direct') {
  const queued = buildPendingUserMessage({
    renderedText: 'Run the tests',
    source: 'app',
    actorUserId: 'u1',
  })
  const waiting = async () => (await listPendingUserMessages('u1', sessionId)).map((m) => m.id)
  const steps: string[] = []
  let lost: LostPrompt | undefined

  if (from === 'queue') await enqueuePendingUserMessage('u1', sessionId, queued)
  const handOff = previewHandOff(
    {
      userId: 'u1',
      sessionId,
      queued,
      direct: from === 'direct',
      endpoint: {},
      onPromptLost: (prompt: LostPrompt) => {
        steps.push('told')
        lost = prompt
      },
    } as never,
    { current: () => ({ abortController: new AbortController() }) } as never,
  )

  await handOff.lost([], async () => steps.push('recorded'))
  const meanwhile = await waiting()
  const settled = await lost?.putBack()

  expect(steps).toEqual(['recorded', 'told'])
  expect(lost?.id).toBe(handOff.promptId)

  return { meanwhile, settled, after: await waiting(), id: queued.id }
}

test('a send waits only once it is known that the agent never had it, and only once', async () => {
  for (const from of ['queue', 'direct'] as const) {
    const { meanwhile, settled, after, id } = await drop(`conv-lost-${from}`, from)

    // Nothing left to run while the runtime may still have the prompt.
    expect(meanwhile).toEqual([])
    expect(settled).toBe(true)
    expect(after).toEqual([id])
  }
})

test('a send its sender took back stays gone', async () => {
  const { settled, after } = await drop('conv-lost-withdrawn', 'taken-back')

  expect(settled).toBe(true)
  expect(after).toEqual([])
})
