import { getConversationBySessionId } from '@/lib/agent/db'
import { isBot } from '@/lib/agent/db/access'
import { logError, logEvent } from '@/lib/observability'

import { apnsCredentials, isDeadToken, sendApns } from './apns'
import { beginLiveActivityStart, pushDeviceStore, takeLiveActivityPending } from './devices'
import { isActive, liveActivityCard } from './live-activity-card'
import { idleWindow, scheduleIdleEnd } from './live-activity-idle'
import { liveActivityStore } from './live-activity-store'
import { conversationTitle } from './turn-outcome'
import { watcherCanRead } from './watchers'

import type { ApnsCredentials, ApnsRequest, ApnsResponse } from './apns'
import type { PushDevice } from './devices'
import type {
  LiveActivityPhase,
  LiveActivityRow,
  LiveActivitySession,
  LiveActivityStore,
  LiveActivityToken,
} from './live-activity-store'
import type { PushConversation } from './notification-identity'
import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'

export type {
  LiveActivityPhase,
  LiveActivityRow,
  LiveActivitySession,
  LiveActivityStore,
  LiveActivityToken,
} from './live-activity-store'

// Resends after a throttled or failed APNs request.
export const LIVE_ACTIVITY_RETRY_MS = [5_000, 30_000, 120_000]
// iOS ends a card 8 hours after it starts; an older token shows nothing.
export const LIVE_ACTIVITY_LIFETIME_MS = 8 * 60 * 60 * 1000

/** The status the app shows for this runtime state (iOS `AgentThreadBadge`). */
export function liveActivityPhase(state: SessionExecutionState): LiveActivityPhase {
  if (state.schemaVersion !== 2 || state.state === 'disconnected' || state.state === 'unsupported')
    return 'unavailable'
  if (state.phase === 'resume_disconnected') return 'stopped'
  if (state.requests?.some((request) => request.kind !== 'client-tool')) return 'approval'
  if (state.state === 'active' || state.phase === 'background_tools') return 'running'

  return 'done'
}

export type LiveActivityDeps = {
  credentials: () => ApnsCredentials | null
  liveActivities: LiveActivityStore
  send: (credentials: ApnsCredentials, request: ApnsRequest) => Promise<ApnsResponse>
  conversation: (sessionId: string) => Promise<PushConversation | null>
  canRead: (conversation: PushConversation, userId: string) => Promise<boolean>
  devices: (userId: string) => Promise<PushDevice[]>
  /** False while the phone waits for a card already started; `pending` then waits too. */
  startCard: typeof beginLiveActivityStart
  pendingRows: typeof takeLiveActivityPending
  now: () => number
  schedule: (work: () => void, delayMs: number) => void
}

/** The app icon the phone showing this card picked, for the card's mark. */
const cardIcon = async (deps: LiveActivityDeps, { userId, deviceId }: LiveActivityToken) =>
  deviceId ? (await deps.devices(userId)).find((d) => d.deviceId === deviceId)?.appIcon : null

/** Sends each token its whole card as an update: the card stays up between
 *  turns so the next one reuses it, and ends once it has sat idle (see
 *  `live-activity-idle`). A token is dropped only once APNs says it is dead;
 *  anything else is retried unless the phase changed meanwhile (its own
 *  delivery covers those tokens). True when a token was dead. */
async function deliver(
  deps: LiveActivityDeps,
  session: LiveActivitySession,
  tokens: LiveActivityToken[],
  attempt = 0,
): Promise<boolean> {
  const credentials = deps.credentials()

  if (!credentials) return false
  const now = Math.floor(deps.now() / 1000)
  const retry: LiveActivityToken[] = []
  let dead = false

  await Promise.all(
    tokens.map(async (token) => {
      try {
        const listed = await deps.liveActivities.forToken(token.token)
        const card = liveActivityCard(listed, await cardIcon(deps, token))
        const idle = idleWindow(listed)
        const response = await deps.send(credentials, {
          deviceToken: token.token,
          environment: token.environment,
          pushType: 'liveactivity',
          priority: session.phase === 'approval' ? 10 : 5, // 5 spares the iOS update budget
          payload: {
            aps: {
              timestamp: now,
              event: 'update',
              'content-state': card,
              ...(idle === null ? {} : { 'stale-date': now + idle }),
            },
          },
        })

        if (isDeadToken(response)) {
          dead = true
          await deps.liveActivities.removeToken(token.token)
        } else if (response.status === 200) {
          if (idle !== null) scheduleIdleEnd(deps, token, listed, card, idle)
        } else {
          logEvent('warn', 'push.live_activity.rejected', {
            status: response.status,
            reason: response.reason ?? null,
            attempt,
          })
          retry.push(token)
        }
      } catch (error) {
        logError('push.live_activity.send_failed', error, {
          session_id: session.sessionId,
          attempt,
        })
        retry.push(token)
      }
    }),
  )
  const delay = LIVE_ACTIVITY_RETRY_MS[attempt]

  if (retry.length > 0 && delay !== undefined) {
    deps.schedule(() => {
      void retryIfCurrent(deps, session, retry, attempt + 1).catch((error: unknown) => {
        logError('push.live_activity_failed', error)
      })
    }, delay)
  }

  return dead
}

async function retryIfCurrent(
  deps: LiveActivityDeps,
  session: LiveActivitySession,
  tokens: LiveActivityToken[],
  attempt: number,
): Promise<void> {
  const current = await deps.liveActivities.get(session.sessionId)

  if (!current || current.phase !== session.phase) return
  const registered = tokens.filter((t) => current.tokens.some((c) => c.token === t.token))

  if (registered.length > 0) await deliver(deps, current, registered, attempt)
}

/** Puts a session on an activity's card and brings that card up to the
 *  runtime's current state (a turn can end before the phone gets a token).
 *  The token is stored first, so a state arriving meanwhile either sees it or
 *  is the one read here. */
export async function registerLiveActivityToken(
  deps: LiveActivityDeps,
  sessionId: string,
  token: LiveActivityToken,
  row: LiveActivityRow,
  state: SessionExecutionState | null,
): Promise<void> {
  const added = await deps.liveActivities.addToken(sessionId, token, row)
  // A card the backend started: conversations that ran while it came up join it.
  const pending = token.deviceId
    ? (await deps.pendingRows(token.userId, token.deviceId)).filter(
        (p) => p.sessionId !== sessionId,
      )
    : []

  for (const { sessionId: id, ...pendingRow } of pending)
    await deps.liveActivities.addToken(id, token, pendingRow)
  const changed = state
    ? await deps.liveActivities.setPhase(sessionId, liveActivityPhase(state))
    : null

  if (changed) await deliver(deps, changed, changed.tokens)
  else if (pending.length > 0 || (added.phase && added.phase !== 'running'))
    await deliver(deps, added, [token])
}

/** Puts a conversation that started running on each watcher's card: the one
 *  their phone shows, or, on a phone without one, a new card started over
 *  APNs. That card's token comes back through `registerLiveActivityToken`.
 *  A Bot never joins: it runs on every message, trigger and webhook and has
 *  no Task to finish, so its turns reach the phone as chat pushes (#6539). */
async function join(deps: LiveActivityDeps, session: LiveActivitySession): Promise<void> {
  const credentials = deps.credentials()
  const conversation = credentials ? await deps.conversation(session.sessionId) : null

  if (!credentials || !conversation || isBot(conversation)) return
  const row = { teamId: conversation.teamId ?? '', title: conversationTitle(conversation) }
  const listed = new Set(session.tokens.map((t) => t.token))
  const since = deps.now() - LIVE_ACTIVITY_LIFETIME_MS

  await Promise.all(
    (conversation.watcherIds ?? []).map(async (userId) => {
      if (!(await deps.canRead(conversation, userId))) return
      const cards = (await deps.liveActivities.tokensForUser(userId)).filter(
        (t) => (t.registeredAt?.getTime() ?? 0) > since,
      )

      for (const card of cards) {
        if (!listed.has(card.token))
          await deps.liveActivities.addToken(session.sessionId, card, row)
      }
      const starts = (await deps.devices(userId)).flatMap(({ deviceId, environment, ...d }) =>
        d.liveActivityStartToken && !cards.some((c) => c.deviceId === deviceId)
          ? [{ deviceId, deviceToken: d.liveActivityStartToken, environment, icon: d.appIcon }]
          : [],
      )

      await Promise.all(
        starts.map(async ({ deviceId, deviceToken, environment, icon }) => {
          const pending = { sessionId: session.sessionId, ...row }

          if (!(await deps.startCard(userId, deviceId, pending))) return
          try {
            const response = await deps.send(credentials, {
              deviceToken,
              environment,
              pushType: 'liveactivity',
              priority: 5,
              payload: {
                aps: {
                  timestamp: Math.floor(deps.now() / 1000),
                  event: 'start',
                  'attributes-type': 'TurnActivityAttributes',
                  attributes: {},
                  'content-state': liveActivityCard([{ ...session, ...row }], icon),
                  // A start without an alert is dropped: iOS logs "Received
                  // start without an alert configuration" and no card appears.
                  // Only a start carries one; the card now stays up between
                  // turns, so this does not alert on every turn.
                  alert: { title: row.title, body: 'Running' },
                },
              },
            })

            if (response.status !== 200) {
              logEvent('warn', 'push.live_activity.start_rejected', {
                status: response.status,
                reason: response.reason ?? null,
              })
            }
          } catch (error) {
            logError('push.live_activity.start_failed', error, { session_id: session.sessionId })
          }
        }),
      )
    }),
  )
}

/** Moves the session's Live Activities to the runtime's newest state. */
export async function recordLiveActivityState(
  deps: LiveActivityDeps,
  sessionId: string,
  state: SessionExecutionState,
): Promise<void> {
  const changed = await deps.liveActivities.setPhase(sessionId, liveActivityPhase(state))

  if (!changed) return
  if (!isActive(changed.phase)) {
    await deliver(deps, changed, changed.tokens)

    return
  }
  await join(deps, changed)
  const session = (await deps.liveActivities.get(sessionId)) ?? changed

  // A card swiped away while the app was closed answers dead: start a new one.
  if (await deliver(deps, session, session.tokens)) await join(deps, session)
}

export const liveActivityDeps: LiveActivityDeps = {
  credentials: apnsCredentials,
  liveActivities: liveActivityStore,
  send: sendApns,
  conversation: getConversationBySessionId,
  canRead: (conversation, userId) => watcherCanRead(conversation, userId),
  devices: async (userId) =>
    (await pushDeviceStore.listForUser(userId)).filter((d) => d.platform === 'ios'),
  startCard: beginLiveActivityStart,
  pendingRows: takeLiveActivityPending,
  now: Date.now,
  schedule: (work, delayMs) => {
    setTimeout(work, delayMs).unref()
  },
}

export function notifyLiveActivities(sessionId: string, state: SessionExecutionState): void {
  if (!apnsCredentials()) return
  void recordLiveActivityState(liveActivityDeps, sessionId, state).catch((error: unknown) => {
    logError('push.live_activity_failed', error)
  })
}
