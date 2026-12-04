import { logError } from '@/lib/observability'

import { SESSION_ALERT_APS, SESSION_QUIET_APS } from './apns'
import { LIVE_ACTIVITY_LIFETIME_MS } from './live-activities'
import { LIVE_ACTIVITY_ROWS } from './live-activity-card'
import { idleWindow } from './live-activity-idle'
import { liveActivityStore } from './live-activity-store'

import type { PushDevice } from './devices'
import type { LiveActivityStore } from './live-activity-store'

export type CardDeps = { liveActivities: LiveActivityStore; now: () => number }

/** The user's phones whose Live Activity shows this conversation as one of its
 *  rows, not under "+N more". A card is in the store until it ends or the
 *  phone reports it dismissed. Its idle end is an in-memory timer, so a card
 *  with nothing running counts only until its `stale-date` (last change plus
 *  the idle window): past that the phone may show it stale, or not at all.
 *  Cards registered without a device id (older apps) are left out. */
export async function devicesShowingSession(
  deps: CardDeps,
  userId: string,
  sessionId: string,
): Promise<Set<string>> {
  const session = await deps.liveActivities.get(sessionId)
  const since = deps.now() - LIVE_ACTIVITY_LIFETIME_MS
  const showing = new Set<string>()

  for (const token of session?.tokens ?? []) {
    if (token.userId !== userId || !token.deviceId) continue
    if ((token.registeredAt?.getTime() ?? 0) <= since) continue
    const listed = await deps.liveActivities.forToken(token.token)
    const idle = idleWindow(listed)
    const changedAt = Math.max(...listed.map((s) => s.updatedAt.getTime()))

    if (idle !== null && deps.now() - changedAt >= idle * 1000) continue
    if (listed.slice(0, LIVE_ACTIVITY_ROWS).some((row) => row.sessionId === sessionId))
      showing.add(token.deviceId)
  }

  return showing
}

export const showingOnCard = (userId: string, sessionId: string) =>
  devicesShowingSession({ liveActivities: liveActivityStore, now: Date.now }, userId, sessionId)

type Aps = typeof SESSION_ALERT_APS | typeof SESSION_QUIET_APS
export type SessionAps = Partial<typeof SESSION_ALERT_APS & typeof SESSION_QUIET_APS>

/** A passive alert carries no sound; any other sounds unless its aps names one. */
export const apsSound = (aps?: SessionAps) =>
  aps?.['interruption-level'] ? {} : { sound: 'default' }

/** Splits a turn's devices: iPhones whose card already shows the conversation
 *  get it quietly, the rest are alerted as before. Without `showing`, or when
 *  the card lookup fails, all are: quiet is only an optimisation. */
export async function splitByCard(
  showing: ((userId: string, sessionId: string) => Promise<ReadonlySet<string>>) | undefined,
  userId: string,
  sessionId: string,
  devices: PushDevice[],
): Promise<[PushDevice[], Aps][]> {
  const lookup = showing ? showing(userId, sessionId) : Promise.resolve(new Set<string>())
  const onCard = await lookup.catch((error: unknown) => {
    logError('push.live_activity.card_lookup_failed', error, { session_id: sessionId })

    return new Set<string>()
  })
  const quiet = devices.filter((d) => d.platform === 'ios' && onCard.has(d.deviceId))
  const alert = devices.filter((d) => !quiet.includes(d))

  return (
    [
      [alert, SESSION_ALERT_APS],
      [quiet, SESSION_QUIET_APS],
    ] as [PushDevice[], Aps][]
  ).filter(([targets]) => targets.length > 0)
}
