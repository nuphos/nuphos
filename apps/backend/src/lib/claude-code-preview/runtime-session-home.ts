import { randomUUID } from 'node:crypto'

import { agentConversations } from '@/lib/agent/db/shared'
import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { AppError } from '@/lib/errors'
import { logError, logEvent } from '@/lib/observability'

import { controlRegistry } from './agent-chat-registry'
import { resolveLocalRuntimeEndpoint } from './local-runtime-catalog'
import { developmentRuntimeEndpoint, requireRuntimeInstance } from './runtime-catalog'
import { RECLAIM_SESSION_HOME_PROGRAM, reclaimed } from './runtime-session-home-program'
import { conversationExecutionState } from './session-execution-state'
import { RUNTIME_SESSION_TTL_MS } from './session-release'

import type { AgentConversation } from '@/lib/agent/db/shared'
import type { Filter } from 'mongodb'

export { RECLAIM_SESSION_HOME_PROGRAM }

const RETRY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

// Conversations whose home is no longer needed: archived ones, and trigger runs
// nobody archives once the runtime has ended their inner session for idleness. A
// move queues the home it leaves, like an archive (see moveConversationRuntime).
function reclaimableFilter(now: Date, since = new Date(0)): Filter<AgentConversation> {
  return {
    $or: [
      { archivedAt: { $gt: since } },
      {
        'metadata.trigger.id': { $exists: true },
        lastActiveAt: {
          $lte: new Date(now.getTime() - RUNTIME_SESSION_TTL_MS),
          $gt: since,
        },
      },
    ],
  }
}

/** What made a conversation's home reclaimable, and when. */
function reclaimReason(conversation: ReclaimCandidate) {
  if (conversation.archivedAt) return { field: 'archivedAt', at: conversation.archivedAt }

  // An idle trigger run, the only other match.
  return conversation.lastActiveAt ? { field: 'lastActiveAt', at: conversation.lastActiveAt } : null
}

type ReclaimCandidate = Pick<
  AgentConversation,
  | 'teamId'
  | 'sessionId'
  | 'userId'
  | 'agentRuntime'
  | 'runtimeId'
  | 'claudeCodePreview'
  | 'runtimeMigration'
  | 'archivedAt'
  | 'archiveHomePendingEpochs'
  | 'lastActiveAt'
> & { sessionHomeReclaimedAt?: Date } // Set once the home is gone since it became reclaimable.

const RECLAIM_PROJECTION = {
  teamId: 1,
  sessionId: 1,
  userId: 1,
  agentRuntime: 1,
  runtimeId: 1,
  claudeCodePreview: 1,
  runtimeMigration: 1,
  archivedAt: 1,
  lastActiveAt: 1,
}

/**
 * Removes a reclaimable conversation's CLI home once the runtime reports no live
 * session for it. Returns false to have a later sweep retry: still reclaimable
 * but in use, or the runtime is unreachable right now. Every computer, a Box or
 * someone's own, is reached over its control channel: an archived conversation's
 * folder goes as soon as nothing uses it (Yuanlin, #3939).
 */
export async function reclaimSessionHome(sessionId: string, now = new Date()): Promise<boolean> {
  // Re-read now: the sweep can run long, and a restored or resumed conversation keeps its home.
  const conversation = (await agentConversations().findOne(
    { sessionId, ...reclaimableFilter(now) },
    { projection: RECLAIM_PROJECTION },
  )) as ReclaimCandidate | null

  if (!conversation) return false
  const { teamId, runtimeId, agentRuntime: provider = 'claude-code' } = conversation

  if (!teamId || !runtimeId) return true
  const endpoint = await controlEndpoint(teamId, runtimeId, provider)

  if (!endpoint) return false
  // Only the runtime knows whether its inner session (and any async task) is live.
  if ((await conversationExecutionState(conversation)).state !== 'dormant') return false

  return runReclaimJob(teamId, endpoint, sessionId)
}

/** Reclaim each archived generation on its own; the latest one's home marks the Task reclaimed. */
export async function reclaimPendingArchiveHome(
  sessionId: string,
  now = new Date(),
): Promise<boolean> {
  const conversations = agentConversations()
  const conversation = await conversations.findOne({ sessionId })

  if (!conversation?.archiveHomePendingEpochs?.length) return true
  let waiting = false

  for (const home of conversation.archiveHomePendingEpochs) {
    // A generation whose job fails stays queued and does not hold back the others.
    const done = await reclaimArchivedGeneration(conversation.teamId, home, sessionId).catch(
      (error: unknown) => {
        logError('agent.session_home_reclaim.failed', error, {
          session_id: sessionId,
          epoch: home.epoch,
        })

        return false
      },
    )

    waiting ||= !done
    if (!done) continue
    await conversations.updateOne({ sessionId }, { $pull: { archiveHomePendingEpochs: home } })
    if (done === true)
      await conversations.updateOne(
        { sessionId, sessionHomeEpoch: { $not: { $gt: home.epoch } } },
        { $set: { sessionHomeReclaimedAt: now } },
      )
  }

  return !waiting
}

/** One archived generation: true once gone or unreachable for good, 'single' for the sweep. */
async function reclaimArchivedGeneration(
  teamId: string | undefined,
  home: NonNullable<AgentConversation['archiveHomePendingEpochs']>[number],
  sessionId: string,
): Promise<boolean | 'single'> {
  if (!teamId || !home.runtimeId) return true
  const endpoint = await controlEndpoint(teamId, home.runtimeId, home.provider)

  // The home stays queued for the next sweep, and says why.
  const waits = (reason: string) => {
    logEvent('info', 'agent.session_home_reclaim.waiting', {
      session_id: sessionId,
      runtime_id: home.runtimeId,
      epoch: home.epoch,
      reason,
    })

    return false
  }

  // Offline waits; a removed runtime takes its homes with it.
  if (!endpoint)
    return (await runtimeRemoved(teamId, home.runtimeId)) || waits('runtime_unreachable')

  await controlRegistry.acquire(teamId, endpoint)
  if (!controlRegistry.runtimeJobs(teamId, endpoint).includes('session-homes-v2')) return 'single'

  return (await runReclaimJob(teamId, endpoint, sessionId, home.epoch)) || waits('in_use')
}

const runtimeRemoved = (teamId: string, runtimeId: string) =>
  requireRuntimeInstance(teamId, runtimeId, parseLocalRuntimeId(runtimeId)?.userId).then(
    () => false,
    (error: unknown) => error instanceof AppError && error.code === 'runtime_not_found',
  )

async function controlEndpoint(
  teamId: string,
  runtimeId: string,
  provider: NonNullable<AgentConversation['agentRuntime']>,
) {
  const local = parseLocalRuntimeId(runtimeId)

  // The computer's owner can always use it; one removed or offline is retried later.
  if (local)
    return resolveLocalRuntimeEndpoint(teamId, runtimeId, local.userId, 'control').catch(
      () => undefined,
    )

  return runtimeId === `development-${provider}`
    ? developmentRuntimeEndpoint(provider, 'control')
    : undefined
}

async function runReclaimJob(
  teamId: string,
  endpoint: NonNullable<Awaited<ReturnType<typeof controlEndpoint>>>,
  sessionId: string,
  epoch?: number,
): Promise<boolean> {
  const client = await controlRegistry.acquire(teamId, endpoint)
  const jobs = controlRegistry.runtimeJobs(teamId, endpoint)
  const params = epoch === undefined ? { sessionId } : { sessionId, epoch }
  // A computer's own fixed jobs take the params alone; the runtime image and older
  // computers run the program they are sent, as `panel` or their `session-homes-v2`.
  const fixed = jobs.includes('session-homes')
  let job = fixed ? 'session-homes' : 'panel'

  if (epoch !== undefined) job = 'session-homes-v2'
  if (!jobs.includes(job)) return false
  const stdin = JSON.stringify(
    fixed ? params : { runner: RECLAIM_SESSION_HOME_PROGRAM, script: '', params },
  )
  const result = await client.runJob(
    { jobId: randomUUID(), env: {}, timeoutMs: 60_000, maxStdoutBytes: 1024, job, stdin },
    65_000,
  )

  if (result.timedOut || result.exitCode !== 0 || typeof result.stdout !== 'string')
    throw new Error(`Reclaiming the session home failed: ${JSON.stringify(result)}`)

  return reclaimed(result.stdout, sessionId)
}

/**
 * Hourly: reclaimable conversations whose home is not reclaimed since they
 * became reclaimable. One that is still running is retried on the next sweep.
 */
export async function reclaimSessionHomes(now = new Date()): Promise<number> {
  const candidates = (await agentConversations()
    .find(reclaimableFilter(now, new Date(now.getTime() - RETRY_WINDOW_MS)), {
      projection: {
        sessionId: 1,
        archivedAt: 1,
        archiveHomePendingEpochs: 1,
        lastActiveAt: 1,
        sessionHomeReclaimedAt: 1,
      },
    })
    .toArray()) as ReclaimCandidate[]
  let reclaimed = 0

  for (const conversation of candidates) {
    if (conversation.archiveHomePendingEpochs?.length) continue
    // An unarchived trigger run counts from its last turn; a later turn reclaims again.
    const reason = reclaimReason(conversation)

    if (!reason) continue
    if (conversation.sessionHomeReclaimedAt && conversation.sessionHomeReclaimedAt >= reason.at)
      continue
    try {
      if (!(await reclaimSessionHome(conversation.sessionId, now))) continue
      await agentConversations().updateOne(
        { sessionId: conversation.sessionId, [reason.field]: reason.at },
        { $set: { sessionHomeReclaimedAt: now } },
      )
      reclaimed += 1
    } catch (err) {
      logError('agent.session_home_reclaim.failed', err, { session_id: conversation.sessionId })
    }
  }
  if (reclaimed > 0) logEvent('info', 'agent.session_home_reclaim.swept', { reclaimed })

  return reclaimed
}
