import { beforeEach, describe, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'

type Meeting = { botId: string; botName: string; url: string; endedAt?: Date }

let recent: { meeting: Meeting }[] = []
let filter: Record<string, unknown> | undefined

useAgentDb({
  agentConversations: () => ({
    find: (query: Record<string, unknown>) => {
      filter = query

      return { toArray: () => Promise.resolve(recent) }
    },
  }),
})

const { assertCanJoin } = await import('./meetings')

const now = Date.parse('2026-11-14T00:00:00Z')
const call = new URL('https://meet.google.com/abc-defg-hij')
const sent = (url: string, endedAt?: Date) => ({
  meeting: { botId: 'b', botName: 'Ada', url, ...(endedAt ? { endedAt } : {}) },
})
const others = (count: number) =>
  Array.from({ length: count }, (_, i) => sent(`https://meet.google.com/other-${String(i)}`))

beforeEach(() => {
  recent = []
  filter = undefined
})

describe('assertCanJoin', () => {
  test('reads the team’s meeting Tasks from the last 24 hours', async () => {
    await assertCanJoin('team-1', call, 20, now)

    const since = new Date(now - 24 * 60 * 60 * 1000)

    expect(filter).toEqual({
      teamId: 'team-1',
      lastActiveAt: { $gte: since },
      createdAt: { $gte: since },
      'meeting.botId': { $exists: true },
    })
  })

  test('lets a team under its limit join', async () => {
    recent = others(19)

    await expect(assertCanJoin('team-1', call, 20, now)).resolves.toBeUndefined()
  })

  test('refuses a team at its limit', async () => {
    recent = others(20)

    await expect(assertCanJoin('team-1', call, 20, now)).rejects.toThrow('20 bots')
  })

  test('refuses a call a bot from the team is still in, whatever the link’s query string', async () => {
    recent = [sent('https://meet.google.com/abc-defg-hij?authuser=0')]

    await expect(assertCanJoin('team-1', call, 20, now)).rejects.toThrow(
      'Ada from this team is already in that call.',
    )
  })

  test('lets a bot back into a call whose last bot has left', async () => {
    recent = [sent('https://meet.google.com/abc-defg-hij', new Date(now - 60_000))]

    await expect(assertCanJoin('team-1', call, 20, now)).resolves.toBeUndefined()
  })
})
