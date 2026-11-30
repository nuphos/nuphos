import { describe, expect, test } from 'bun:test'

import { LIVE_ACTIVITY_LIFETIME_MS } from './live-activities'
import { LIVE_ACTIVITY_IDLE_S, LIVE_ACTIVITY_OFFLINE_S } from './live-activity-idle'
import { devicesShowingSession } from './live-activity-quiet'

import type { LiveActivitySession, LiveActivityStore, LiveActivityToken } from './live-activities'

const now = 10 * LIVE_ACTIVITY_LIFETIME_MS
const token = (name: string, extra: Partial<LiveActivityToken> = {}): LiveActivityToken => ({
  token: name,
  userId: 'user-1',
  environment: 'sandbox',
  deviceId: `device-${name}`,
  registeredAt: new Date(now - 1_000),
  ...extra,
})

/** Sessions most recently updated first, as the real store lists them. */
function deps(sessions: LiveActivitySession[]) {
  const liveActivities = {
    get: async (id: string) => sessions.find((s) => s.sessionId === id) ?? null,
    forToken: async (t: string) => sessions.filter((s) => s.tokens.some((x) => x.token === t)),
  } as unknown as LiveActivityStore

  return { liveActivities, now: () => now }
}

const session = (
  sessionId: string,
  tokens: LiveActivityToken[],
  extra: Partial<LiveActivitySession> = {},
): LiveActivitySession => ({
  sessionId,
  phase: 'done',
  tokens,
  updatedAt: new Date(now),
  ...extra,
})

describe('devicesShowingSession', () => {
  test('a visible row on a fresh card counts for that phone only', async () => {
    const d = deps([session('s1', [token('aa'), token('bb', { userId: 'user-2' })])])

    expect(await devicesShowingSession(d, 'user-1', 's1')).toEqual(new Set(['device-aa']))
    expect(await devicesShowingSession(d, 'user-1', 'other')).toEqual(new Set())
  })

  test('a row under "+N more" does not count', async () => {
    const card = token('aa')
    const d = deps(['s1', 's2', 's3', 's4'].map((id) => session(id, [card])))

    expect(await devicesShowingSession(d, 'user-1', 's3')).toEqual(new Set(['device-aa']))
    expect(await devicesShowingSession(d, 'user-1', 's4')).toEqual(new Set())
  })

  test('cards without a device id or past their lifetime do not count', async () => {
    const d = deps([
      session('s1', [
        token('old-app', { deviceId: undefined }),
        token('expired', { registeredAt: new Date(now - LIVE_ACTIVITY_LIFETIME_MS) }),
        token('unknown-age', { registeredAt: undefined }),
      ]),
    ])

    expect(await devicesShowingSession(d, 'user-1', 's1')).toEqual(new Set())
  })

  test('an idle card counts only until its stale-date', async () => {
    const card = token('aa')
    const at = (ms: number) => new Date(now - ms)
    const idle = (ms: number, phase: LiveActivitySession['phase'] = 'done') =>
      deps([session('s1', [card], { phase, updatedAt: at(ms) })])

    expect(
      await devicesShowingSession(idle(LIVE_ACTIVITY_IDLE_S * 1000 - 1), 'user-1', 's1'),
    ).toEqual(new Set(['device-aa']))
    expect(await devicesShowingSession(idle(LIVE_ACTIVITY_IDLE_S * 1000), 'user-1', 's1')).toEqual(
      new Set(),
    )
    expect(
      await devicesShowingSession(
        idle(LIVE_ACTIVITY_OFFLINE_S * 1000, 'unavailable'),
        'user-1',
        's1',
      ),
    ).toEqual(new Set())
  })

  test('a card with a running row counts however long ago it changed', async () => {
    const card = token('aa')
    const d = deps([
      session('s2', [card], { phase: 'running', updatedAt: new Date(now - 2 * 60 * 60 * 1000) }),
      session('s1', [card], { updatedAt: new Date(now - 2 * 60 * 60 * 1000) }),
    ])

    expect(await devicesShowingSession(d, 'user-1', 's1')).toEqual(new Set(['device-aa']))
  })
})
