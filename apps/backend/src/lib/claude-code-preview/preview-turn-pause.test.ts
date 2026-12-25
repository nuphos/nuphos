import { beforeEach, describe, expect, test } from 'bun:test'

import { useRedis } from '@/lib/test/doubles/redis'
import { useFakeRuntimeRequests } from '@/lib/test/doubles/runtime-request-store'

useRedis({ redisEnabled: () => false, withRedis: async () => null })

const { registerPreviewWait, resetLocalPreviewWaits, resolvePreviewDecision } =
  await import('./decision-waiter')
const { watchPreviewTurnPauses } = await import('./preview-turn-pause')
const { listOwnCard, resetOwnCards } = await import('./own-card-waits')

beforeEach(() => {
  resetLocalPreviewWaits()
  resetOwnCards()
})

describe('watchPreviewTurnPauses', () => {
  test('reports each wait once as a pause and once as a resume, and an agent permission only as a resume', async () => {
    const events: string[] = []
    const controller = new AbortController()
    const watching = watchPreviewTurnPauses({
      userId: 'u1',
      sessionId: 'conv-1',
      signal: controller.signal,
      pollMs: 5,
      onPause: (wait) => {
        events.push(`pause:${wait.kind}`)
      },
      onResume: (wait, decision) => {
        events.push(`resume:${wait.kind}:${String(decision.streamId)}`)
      },
    })

    const asked = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'agent-permission',
      ref: 'tool-1',
    })
    const wait = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'permission-grant',
    })

    await new Promise((resolve) => setTimeout(resolve, 30))
    await resolvePreviewDecision({
      userId: 'u1',
      sessionId: 'conv-1',
      waitId: wait.waitId,
      payload: { decision: 'approved' },
      streamId: 'st-9',
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    await resolvePreviewDecision({
      userId: 'u1',
      sessionId: 'conv-1',
      waitId: asked.waitId,
      payload: { decision: 'approved' },
      streamId: 'st-10',
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    controller.abort()
    await watching

    expect(events).toEqual([
      'pause:permission-grant',
      'resume:permission-grant:st-9',
      'resume:agent-permission:st-10',
    ])
  })

  test('a card Nuphos shows itself moves the turn even when answered between two looks', async () => {
    const resumed: (string | undefined)[] = []
    const controller = new AbortController()
    const watching = watchPreviewTurnPauses({
      userId: 'u1',
      sessionId: 'conv-1',
      signal: controller.signal,
      pollMs: 60,
      onPause: () => {},
      onResume: (_wait, decision) => {
        resumed.push(decision.streamId)
      },
    })

    // The watcher has looked once; the card is asked and answered before it looks again.
    await new Promise((resolve) => setTimeout(resolve, 10))
    const card = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'agent-permission',
      ref: 'nuphos-card-1',
    })
    const unlist = await listOwnCard(card)

    await resolvePreviewDecision({
      userId: 'u1',
      sessionId: 'conv-1',
      waitId: card.waitId,
      payload: { decision: 'approved' },
      streamId: 'st-11',
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await unlist()
    controller.abort()
    await watching

    expect(resumed).toEqual(['st-11'])
  })

  test('a card left listed by an earlier turn does not move this one', async () => {
    const resumed: (string | undefined)[] = []
    const card = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'agent-permission',
      ref: 'nuphos-card-2',
    })

    await listOwnCard(card)
    await resolvePreviewDecision({
      userId: 'u1',
      sessionId: 'conv-1',
      waitId: card.waitId,
      payload: { decision: 'approved' },
      streamId: 'st-old',
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const controller = new AbortController()
    const watching = watchPreviewTurnPauses({
      userId: 'u1',
      sessionId: 'conv-1',
      signal: controller.signal,
      pollMs: 5,
      onPause: () => {},
      onResume: (_wait, decision) => {
        resumed.push(decision.streamId)
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 30))
    controller.abort()
    await watching

    expect(resumed).toEqual([])
  })
})

useFakeRuntimeRequests()
