import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { assertMayJoinMeetings, meetingDurationSeconds, meetingUsage } from './usage'

import type * as dbActual from '@/lib/db'

const realFetch = globalThis.fetch
const realUrl = config.entitlementsUrl
let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })

beforeEach(() => {
  memory = portabilityDb()
  config.entitlementsUrl = undefined
})

afterEach(() => {
  globalThis.fetch = realFetch
  config.entitlementsUrl = realUrl
})

describe('meetingDurationSeconds', () => {
  test('prefers explicit durationSeconds and falls back only to endedAt - joinedAt', () => {
    expect(meetingDurationSeconds({ botId: 'b1', durationSeconds: 185 })).toBe(185)
    expect(
      meetingDurationSeconds({
        botId: 'b2',
        joinedAt: new Date('2026-12-10T10:00:00Z'),
        endedAt: new Date('2026-12-10T10:12:30Z'),
      }),
    ).toBe(750)
  })

  test('never falls back to conversation createdAt when joinedAt and durationSeconds are absent', () => {
    expect(
      meetingDurationSeconds({
        botId: 'legacy-bot',
        endedAt: new Date('2026-12-10T10:30:00Z'),
      }),
    ).toBe(0)
  })
})

describe('meetingUsage and the monthly limit', () => {
  const now = new Date('2026-12-17T12:00:00Z')

  test('sums current UTC month minutes across all Recall meetings and omits includedMinutes when uncapped', async () => {
    const teamId = new ObjectId()

    memory.rows('agent_conversations').push(
      {
        _id: 'c1',
        teamId: teamId.toHexString(),
        createdAt: new Date('2026-12-02T09:00:00Z'),
        lastActiveAt: new Date('2026-12-02T09:30:00Z'),
        meeting: {
          botId: 'b1',
          botName: 'Ada',
          url: 'https://meet.google.com/abc-defg-hij',
          durationSeconds: 1800,
        },
      },
      {
        _id: 'c2',
        teamId: teamId.toHexString(),
        createdAt: new Date('2026-12-05T14:00:00Z'),
        lastActiveAt: new Date('2026-12-05T14:15:00Z'),
        meeting: {
          botId: 'b2',
          botName: 'Ada',
          url: 'https://zoom.us/j/123456',
          joinedAt: new Date('2026-12-05T14:01:00Z'),
          endedAt: new Date('2026-12-05T14:11:30Z'),
        },
      },
      // Legacy record without joinedAt or durationSeconds: must contribute 0, never endedAt - createdAt.
      {
        _id: 'c3-legacy',
        teamId: teamId.toHexString(),
        createdAt: new Date('2026-12-01T00:00:00Z'),
        lastActiveAt: new Date('2026-12-15T00:00:00Z'),
        meeting: {
          botId: 'b3',
          botName: 'Ada',
          url: 'https://meet.google.com/old-call-xyz',
          endedAt: new Date('2026-12-15T00:00:00Z'),
        },
      },
      // Previous month: excluded.
      {
        _id: 'c4-prev-month',
        teamId: teamId.toHexString(),
        createdAt: new Date('2026-11-30T23:00:00Z'),
        lastActiveAt: new Date('2026-11-30T23:55:00Z'),
        meeting: {
          botId: 'b4',
          botName: 'Ada',
          url: 'https://meet.google.com/nov-call-xyz',
          durationSeconds: 3000,
        },
      },
    )

    const usage = await meetingUsage(teamId.toHexString(), now)

    // 1800s + 630s = 2430s -> ceil(2430 / 60) = 41 min
    expect(usage).toEqual({
      period: '2026-12',
      usedMinutes: 41,
      resetsAt: '2027-01-01T00:00:00.000Z',
    })
    await expect(assertMayJoinMeetings(teamId.toHexString(), now)).resolves.toBeUndefined()
  })

  test('shows the limit the entitlements service gives, and passes on its refusal', async () => {
    const teamId = new ObjectId()

    const asked: string[] = []

    config.entitlementsUrl = 'http://entitlements.test'
    globalThis.fetch = ((url: string) => {
      asked.push(url)

      return Promise.resolve(
        Response.json({
          allowed: false,
          code: 'meeting_minutes_exhausted',
          message: 'Your 30 meeting minutes are used up.',
          limitSeconds: 1800,
        }),
      )
    }) as typeof fetch
    memory.rows('agent_conversations').push({
      _id: 'c1',
      teamId: teamId.toHexString(),
      createdAt: new Date('2026-12-03T10:00:00Z'),
      lastActiveAt: new Date('2026-12-03T10:35:00Z'),
      meeting: {
        botId: 'b1',
        botName: 'Ada',
        url: 'https://meet.google.com/abc-defg-hij',
        durationSeconds: 1790,
      },
    })

    const usage = await meetingUsage(teamId.toHexString(), now)

    expect(usage).toEqual({
      period: '2026-12',
      usedMinutes: 30,
      includedMinutes: 30,
      resetsAt: '2027-01-01T00:00:00.000Z',
    })
    await expect(assertMayJoinMeetings(teamId.toHexString(), now)).rejects.toThrow(
      'Your 30 meeting minutes are used up.',
    )
    expect(new Set(asked)).toEqual(
      new Set([
        `http://entitlements.test/teams/${teamId.toHexString()}/allowed/meetings?usedSeconds=1800`,
      ]),
    )
  })
})
