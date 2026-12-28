import { logEvent } from '@/lib/observability'
import { withRedis } from '@/lib/redis'

import type { TeamSession } from './team-openab-runtime'

// Shared wire record: run-lease cleanup and graceful shutdown feed the same adopter.
export const RUNTIME_HANDOFFS_KEY = 'atlas:agent:runtime-handoffs'

export type RuntimeHandoff = {
  teamId: string
  conversationId: string
  ownerUserId: string
  actorUserId: string
  locale: string
  at: number
  attempts?: number
  retryAfter?: number
  /** A teammate's own turn; otherwise the turn acts as the conversation owner. */
  humanTurn?: boolean
  /** Crash recovery must never start a fresh session or replace a newer turn. */
  abandonedStreamId?: string
  /** A turn was open when its replica let go; absent when only background work was left. */
  turnOpen?: boolean
  /** Where the session ran, so an offline computer is waited for instead of tried. */
  runtimeUrl?: string
  /** When the carried turn began, if only Triggers began it, so its normal end stays quiet. */
  triggerTurnSince?: number
}

export const runtimeHandoffField = (handoff: Pick<RuntimeHandoff, 'teamId' | 'conversationId'>) =>
  `${handoff.teamId}:${handoff.conversationId}`

/** A turn whose output this replica carries: a prompt's own, or a transcript left open. */
export const sessionTurnOpen = (session: TeamSession): boolean =>
  session.activeTurn?.cancelled === false || session.autonomousTranscriptOpen === true

export function sessionHandoff(session: TeamSession): Omit<RuntimeHandoff, 'at'> {
  return {
    teamId: session.teamId,
    conversationId: session.conversationId,
    ownerUserId: session.conversationOwnerUserId ?? session.userId,
    actorUserId: session.userId,
    locale: session.locale,
    // Only a teammate's own turn acts as someone other than the owner.
    humanTurn: Boolean(session.runtime?.env?.NUPHOS_SESSION_ACTOR),
    runtimeUrl: session.endpoint.url,
    turnOpen: sessionTurnOpen(session),
  }
}

// Taken by the run the adopted or reattached session's output opens; a newer run of the
// conversation drops it.
const adoptedTriggerTurns = new Map<string, number>()

export function noteAdoptedTriggerTurn({
  conversationId,
  triggerTurnSince,
}: Pick<RuntimeHandoff, 'conversationId' | 'triggerTurnSince'>) {
  if (triggerTurnSince === undefined) adoptedTriggerTurns.delete(conversationId)
  else adoptedTriggerTurns.set(conversationId, triggerTurnSince)
}

/** A Trigger-only turn no run here has carried on yet, so a handoff passes it along. */
export function pendingTriggerTurn(conversationId: string): number | undefined {
  return adoptedTriggerTurns.get(conversationId)
}

export function takeAdoptedTriggerTurn(conversationId: string): number | undefined {
  const since = adoptedTriggerTurns.get(conversationId)

  adoptedTriggerTurns.delete(conversationId)

  return since
}

export async function advertiseRuntimeHandoffs(handoffs: RuntimeHandoff[]): Promise<void> {
  await withRedis((redis) =>
    redis.hset(
      RUNTIME_HANDOFFS_KEY,
      Object.fromEntries(
        handoffs.map((handoff) => [runtimeHandoffField(handoff), JSON.stringify(handoff)]),
      ),
    ),
  )
  logEvent('info', 'agent.runtime_handoff.published', {
    count: handoffs.length,
    session_ids: handoffs.map((handoff) => handoff.conversationId).join(','),
  })
}

/**
 * Ends a claim: the handoff is removed, or replaced by the one to retry. A
 * newer handoff written under the same key meanwhile is left alone.
 */
export async function settleRuntimeHandoff(
  key: string,
  claimed: string,
  next?: RuntimeHandoff,
): Promise<boolean> {
  const settled = await withRedis((redis) =>
    redis.eval(
      `if redis.call('HGET', KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
       if ARGV[3] == '' then return redis.call('HDEL', KEYS[1], ARGV[1]) end
       redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
       return 1`,
      1,
      RUNTIME_HANDOFFS_KEY,
      key,
      claimed,
      next ? JSON.stringify(next) : '',
    ),
  )

  return settled === 1
}

/**
 * A session whose transport dropped while this replica drains has no
 * connection left to close, so it is advertised now instead of at the end of
 * the drain. The drain can take minutes; the runtime waits only 30 s for an
 * output connection before it cancels the turn's tool permission requests.
 */
export async function publishLostSessionHandoff(session: TeamSession): Promise<void> {
  await advertiseRuntimeHandoffs([
    {
      ...sessionHandoff(session),
      triggerTurnSince: pendingTriggerTurn(session.conversationId),
      at: Date.now(),
    },
  ])
}
