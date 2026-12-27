import { expect, test } from 'bun:test'

import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'

type Turn = { text: string; sender: string; session: string; source: string; actor?: string }

const turns: Turn[] = []

useConversationTurn({
  startConversationTurn: async (data, _target, text, source, metadata) => {
    turns.push({
      text,
      sender: metadata?.sender.id ?? '',
      session: data.targetSessionId,
      source,
      actor: data.actorUserId,
    })

    return { status: 'started' as const, run: Promise.resolve(undefined) }
  },
})

const { wakeOnHandBack } = await import('./browser-hand-back')

test('leaving or closing a shown tab wakes its conversation as Nuphos, naming the tab', async () => {
  await wakeOnHandBack(
    { sessionId: 's1', userId: 'owner', teamId: 't1' } as never,
    't1',
    12,
    'teammate',
  )

  expect(turns).toHaveLength(1)
  expect(turns[0]).toMatchObject({
    session: 's1',
    sender: 'nuphos:browser',
    source: 'agent.resource',
    actor: 'teammate',
  })
  expect(turns[0]?.text).toContain('tab 12')
  expect(turns[0]?.text).toContain('read the page')
})
