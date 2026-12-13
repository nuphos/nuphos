import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'

import * as recall from './recall'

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

const status = spyOn(recall, 'meetingBotStatus')

// Test files share a process in CI, so a spy left in place would answer
// recall.test.ts's own meetingBotStatus calls.
afterAll(() => {
  status.mockRestore()
})

beforeEach(() => {
  recent = []
  filter = undefined
  status.mockReset()
  status.mockResolvedValue({ joined: true, last: { code: 'in_call_recording' } })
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

  test('a Meet code in another case, or a Zoom meeting on a regional host, is the same call', async () => {
    recent = [sent('https://meet.google.com/ABC-DEFG-HIJ'), sent('https://us02web.zoom.us/j/123/')]

    await expect(assertCanJoin('team-1', call, 20, now)).rejects.toThrow('already in that call')
    await expect(
      assertCanJoin('team-1', new URL('https://zoom.us/j/123?pwd=x'), 20, now),
    ).rejects.toThrow('already in that call')
  })

  test('a bot Recall says has left does not hold the call, though its end webhook never came', async () => {
    recent = [sent('https://meet.google.com/abc-defg-hij')]
    status.mockResolvedValue({ joined: true, last: { code: 'call_ended' } })

    await expect(assertCanJoin('team-1', call, 20, now)).resolves.toBeUndefined()
    expect(status).toHaveBeenCalledWith('b')
  })

  test('a bot that has left does not let a third in beside one still in the call', async () => {
    recent = [
      { meeting: { botId: 'stale', botName: 'Ada', url: 'https://meet.google.com/abc-defg-hij' } },
      { meeting: { botId: 'live', botName: 'Bob', url: 'https://meet.google.com/abc-defg-hij' } },
    ]
    status.mockImplementation((botId) =>
      Promise.resolve({
        joined: true,
        last: { code: botId === 'stale' ? 'call_ended' : 'in_call_recording' },
      }),
    )

    await expect(assertCanJoin('team-1', call, 20, now)).rejects.toThrow(
      'Bob from this team is already in that call.',
    )
  })

  test('when Recall cannot say, the bot is taken to still be in the call', async () => {
    recent = [sent('https://meet.google.com/abc-defg-hij')]
    status.mockRejectedValue(new Error('Recall is down'))

    await expect(assertCanJoin('team-1', call, 20, now)).rejects.toThrow('already in that call')
  })
})
