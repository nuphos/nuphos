import { logError, logEvent } from '@/lib/observability'

import { isDeadToken } from './apns'
import { isActive, liveActivityCard } from './live-activity-card'

import type { LiveActivityDeps } from './live-activities'
import type { LiveActivitySession, LiveActivityToken } from './live-activity-store'

// A card with nothing running stays up this long, so the next turn reuses it
// instead of starting a new one.
export const LIVE_ACTIVITY_IDLE_S = 30 * 60
// A card left with only unreachable runtimes ends sooner.
export const LIVE_ACTIVITY_OFFLINE_S = 10 * 60

/** The app icon the phone showing this card picked, for the card's mark. */
export const cardIcon = async (deps: LiveActivityDeps, { userId, deviceId }: LiveActivityToken) =>
  deviceId ? (await deps.devices(userId)).find((d) => d.deviceId === deviceId)?.appIcon : null

/** Seconds a card with nothing running or waiting stays up; null otherwise. */
export function idleWindow(listed: LiveActivitySession[]): number | null {
  if (listed.some((s) => isActive(s.phase))) return null

  return listed.some((s) => s.phase === 'unavailable')
    ? LIVE_ACTIVITY_OFFLINE_S
    : LIVE_ACTIVITY_IDLE_S
}

/** What the card showed: any later change gives another one. */
const cardVersion = (listed: LiveActivitySession[]) =>
  JSON.stringify(listed.map((s) => [s.sessionId, s.phase ?? null, s.updatedAt.getTime()]))

/** Ends the card once it has sat idle for its window, unless it changed since:
 *  that change scheduled its own end. The timer is in memory, so a restart
 *  loses it; `sweepIdleLiveActivities` ends the cards it missed. */
export function scheduleIdleEnd(
  deps: LiveActivityDeps,
  token: LiveActivityToken,
  listed: LiveActivitySession[],
  content: unknown,
  windowS: number,
): void {
  const version = cardVersion(listed)

  deps.schedule(() => {
    void endIfIdle(deps, token, version, content).catch((error: unknown) => {
      logError('push.live_activity.idle_end_failed', error)
    })
  }, windowS * 1000)
}

async function endIfIdle(
  deps: LiveActivityDeps,
  token: LiveActivityToken,
  version: string,
  content: unknown,
): Promise<void> {
  const listed = await deps.liveActivities.forToken(token.token)

  if (listed.length === 0 || cardVersion(listed) !== version) return
  await endCard(deps, token, content)
}

async function endCard(
  deps: LiveActivityDeps,
  token: LiveActivityToken,
  content: unknown,
): Promise<void> {
  const credentials = deps.credentials()

  if (!credentials) return
  const now = Math.floor(deps.now() / 1000)
  const response = await deps.send(credentials, {
    deviceToken: token.token,
    environment: token.environment,
    pushType: 'liveactivity',
    priority: 10,
    payload: {
      // A dismissal date in the past removes the card at once; one equal to now
      // can leave it on the lock screen. Low priority may be held back too.
      aps: { timestamp: now, event: 'end', 'content-state': content, 'dismissal-date': now - 60 },
    },
  })

  if (response.status === 200 || isDeadToken(response)) {
    await deps.liveActivities.removeToken(token.token)
  } else {
    logEvent('warn', 'push.live_activity.idle_end_rejected', {
      status: response.status,
      reason: response.reason ?? null,
    })
  }
}

/** Ends every card that has sat idle past its window. The in-memory timers
 *  are lost on a restart or deploy, and never exist on another replica, so
 *  this reads the persisted state instead. Ending twice is harmless: the
 *  first end drops the token. */
export async function sweepIdleLiveActivities(deps: LiveActivityDeps): Promise<void> {
  if (!deps.credentials()) return
  const now = deps.now()
  const tokens = await deps.liveActivities.idleTokens(
    new Date(now - LIVE_ACTIVITY_OFFLINE_S * 1000),
  )

  for (const token of tokens) {
    try {
      const listed = await deps.liveActivities.forToken(token.token)
      const window = idleWindow(listed)
      const changedAt = Math.max(...listed.map((s) => s.updatedAt.getTime()))

      if (window === null || listed.length === 0 || now < changedAt + window * 1000) continue
      await endCard(deps, token, liveActivityCard(listed, await cardIcon(deps, token)))
    } catch (error) {
      logError('push.live_activity.idle_sweep_failed', error)
    }
  }
}

/** The phone's card was dismissed or ended: stop updating it, so the next
 *  turn starts a new one. Only the user's own tokens are dropped. */
export async function forgetLiveActivityToken(
  deps: Pick<LiveActivityDeps, 'liveActivities'>,
  userId: string,
  token: string,
): Promise<void> {
  const owned = await deps.liveActivities.tokensForUser(userId)

  if (owned.some((t) => t.token === token)) await deps.liveActivities.removeToken(token)
}
