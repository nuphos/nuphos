import { randomUUID } from 'node:crypto'

import { config } from '@/config'
import { assertConversationRuntimeAvailable } from '@/lib/claude-code-preview/runtime-portability-store'
import { AppError } from '@/lib/errors'
import { redisEnabled, withRedis } from '@/lib/redis'

import {
  getActiveAgentRunForSession,
  readRunChannels,
  reserveActiveAgentRunForSession,
} from './run-store'
import { activeRunReservationKey } from './run-store/shared'
import { sessionReleased } from './session-released'

import type { AgentRun } from '@/routes/agent/types'

export const agentRuns = new Map<string, AgentRun>()
const agentRunSessionReservations = new Map<string, string>()

function agentRunSessionReservationKey(userId: string, sessionId: string): string {
  return `${userId}:${sessionId}`
}

export function getLocalActiveAgentRun(
  userId: string,
  sessionId: string,
  { claimsOnly = false } = {},
): { streamId: string; startedAt: string; actorUserId: string; channelIds: string[] } | null {
  let latest: AgentRun | null = null

  // eslint-disable-next-line sonarjs/no-empty-collection -- shared map is populated by registerAgentRun in run-registry
  for (const run of agentRuns.values()) {
    if (claimsOnly && run.runtimeOwned) continue
    if (run.userId === userId && run.sessionId === sessionId && !run.done) {
      if (!latest || run.createdAt > latest.createdAt) latest = run
    }
  }

  return latest
    ? {
        streamId: latest.streamId,
        startedAt: new Date(latest.createdAt).toISOString(),
        actorUserId: latest.trace?.userId ?? latest.userId,
        channelIds: latest.channelIds ?? [],
      }
    : null
}

/**
 * A turn of this conversation is in flight on this replica, whoever started it.
 * True from before the turn opens its runtime session until it is done, which is
 * what tells a session nobody will prompt again from one a turn is about to.
 */
export function conversationTurnInFlight(sessionId: string): boolean {
  // eslint-disable-next-line sonarjs/no-empty-collection -- shared map is populated by registerAgentRun in run-registry
  for (const run of agentRuns.values()) if (run.sessionId === sessionId && !run.done) return true

  return false
}

/**
 * The channels the session's running turn answers. A post steered in on another
 * replica is only in the shared store, so that is read whenever there is one.
 */
export async function runChannels(run: {
  userId: string
  sessionId: string
  streamId: string
}): Promise<string[]> {
  if (!redisEnabled()) return getLocalActiveAgentRun(run.userId, run.sessionId)?.channelIds ?? []

  return readRunChannels(run.userId, run.streamId)
}

/**
 * The backend turn holding this session's claim. A turn the runtime started on
 * its own holds none: the runtime's status says whether it can take a message.
 */
export async function activeRunForSession(userId: string, sessionId: string) {
  const local = getLocalActiveAgentRun(userId, sessionId, { claimsOnly: true })

  if (local) return local
  const shared = await getActiveAgentRunForSession(userId, sessionId)

  return shared?.runtimeOwned ? null : shared
}

export async function hasActiveAgentRunForSession(
  userId: string,
  sessionId: string,
): Promise<boolean> {
  return (await activeRunForSession(userId, sessionId)) !== null
}

/** A turn holds the session, on any replica, from its claim on: before it has a run too. */
export async function sessionClaimed(userId: string, sessionId: string): Promise<boolean> {
  if (agentRunSessionReservations.has(agentRunSessionReservationKey(userId, sessionId))) return true
  if (await hasActiveAgentRunForSession(userId, sessionId)) return true

  return (
    redisEnabled() &&
    Boolean(await withRedis((c) => c.exists(activeRunReservationKey(userId, sessionId))))
  )
}

export async function claimAgentRunForSession(
  userId: string,
  sessionId: string,
  runtimeOperation = false,
): Promise<(() => void) | null> {
  // Redis is what keeps two backend replicas from moving or deleting the same
  // conversation at once. Development runs a single replica — and the local dev
  // stack has no Redis at all — so the in-process reservation below is already
  // the whole coordination there.
  if (runtimeOperation && !redisEnabled() && config.nodeEnv !== 'development') {
    throw new AppError(
      503,
      'runtime_coordination_unavailable',
      'Agent moves and deletion require shared run coordination. Please contact your administrator.',
    )
  }
  if (await hasActiveAgentRunForSession(userId, sessionId)) return null

  const key = agentRunSessionReservationKey(userId, sessionId)

  if (agentRunSessionReservations.has(key)) return null
  const token = randomUUID()

  agentRunSessionReservations.set(key, token)

  const releaseRemoteReservation = await reserveActiveAgentRunForSession(userId, sessionId, token)

  if (!releaseRemoteReservation) {
    if (agentRunSessionReservations.get(key) === token) {
      agentRunSessionReservations.delete(key)
    }

    return null
  }

  try {
    if (!runtimeOperation) await assertConversationRuntimeAvailable(sessionId)
  } catch (error) {
    agentRunSessionReservations.delete(key)
    void releaseRemoteReservation()
    throw error
  }
  let released = false

  return () => {
    if (released) return
    released = true
    if (agentRunSessionReservations.get(key) === token) {
      agentRunSessionReservations.delete(key)
    }
    // Only once the reservation is gone can the next turn claim the session.
    void releaseRemoteReservation().then(() => {
      sessionReleased(userId, sessionId)
    })
  }
}
