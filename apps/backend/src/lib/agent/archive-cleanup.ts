import { mapPool } from '@/lib/concurrency'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'

import { descendantSessionIds } from './db/archive'
import { agentConversations } from './db/shared'
import { agentTriggers } from './trigger-db'
import { deleteTrigger } from './trigger-service/delete'

import type { AgentConversation } from './db/shared'
import type { AgentTrigger } from './trigger-db'
import type { OpenAbProvider } from '@/lib/claude-code-preview/runtime-provider'

/** What an archive leaves to finish, and the generations that keep it apart from a restore. */
export type ArchiveCleanupState = {
  archiveTriggersPendingAt?: Date // Archive Trigger cleanup still to finish.
  triggerBindingFence?: string // Serializes Trigger creation with archive.
  triggerArchiveEpoch?: number // Advances on each archive.
  archiveHomePendingEpochs?: { epoch: number; runtimeId: string | null; provider: OpenAbProvider }[] // Homes awaiting cleanup.
  sessionHomeEpoch?: number // Advanced atomically when restoring.
}

type ArchivedTrigger = Pick<AgentTrigger, '_id' | 'userId'>
type CleanupDeps = {
  find: (sessionIds: string[], epoch: number) => Promise<ArchivedTrigger[]>
  remove: (id: string, owner: string) => Promise<void>
}

const deps: CleanupDeps = {
  find: (sessionIds, epoch) =>
    agentTriggers()
      .find(
        {
          targetSessionId: { $in: sessionIds },
          $or: [{ archiveEpoch: { $exists: false } }, { archiveEpoch: { $lt: epoch } }],
        },
        { projection: { _id: 1, userId: 1 } },
      )
      .toArray(),
  remove: deleteTrigger,
}

/** Remove both enabled and disabled Triggers of the archived Tasks using the audited delete path. */
export async function removeArchivedTaskTriggers(
  sessionIds: string[],
  epoch: number,
  cleanup: CleanupDeps = deps,
): Promise<void> {
  if (sessionIds.length === 0) return
  for (const trigger of await cleanup.find(sessionIds, epoch)) {
    if (trigger._id) await cleanup.remove(trigger._id.toHexString(), trigger.userId)
  }
}

/** Retry records written by an archive even if that request failed or the Task was restored. */
export async function retryArchivedTaskTriggers(sessionIds?: string[]): Promise<void> {
  const pending = await agentConversations()
    .find(
      { archiveTriggersPendingAt: { $exists: true }, ...inSessions(sessionIds) },
      { projection: { sessionId: 1, archiveTriggersPendingAt: 1, triggerArchiveEpoch: 1 } },
    )
    .toArray()

  for (const conversation of pending) {
    const cutoff = conversation.archiveTriggersPendingAt

    if (!cutoff) continue
    try {
      await removeArchivedTaskTriggers(
        [conversation.sessionId],
        conversation.triggerArchiveEpoch ?? 1,
      )
      await agentConversations().updateOne(
        {
          sessionId: conversation.sessionId,
          archiveTriggersPendingAt: cutoff,
          triggerArchiveEpoch: conversation.triggerArchiveEpoch,
        },
        { $unset: { archiveTriggersPendingAt: '' } },
      )
    } catch (error) {
      logError('agent.archive_trigger_cleanup.failed', error, {
        session_id: conversation.sessionId,
      })
    }
  }
}

/**
 * The sweep reclaims the home generations archives queued; one whose runtime is
 * offline waits. Only the sweep: two reclaims of one home at once let the second
 * race over one removal (#4629).
 */
export async function retryArchivedHomes(): Promise<void> {
  const { reclaimPendingArchiveHome } =
    await import('@/lib/claude-code-preview/runtime-session-home')
  const pending = await agentConversations()
    .find({ 'archiveHomePendingEpochs.0': { $exists: true } }, { projection: { sessionId: 1 } })
    .toArray()

  for (const { sessionId } of pending) {
    await reclaimPendingArchiveHome(sessionId).catch((error: unknown) => {
      logError('agent.session_home_reclaim.failed', error, { session_id: sessionId })
    })
  }
}

const inSessions = (sessionIds?: string[]) => (sessionIds ? { sessionId: { $in: sessionIds } } : {})

type TreeRoot = Pick<AgentConversation, 'sessionId' | 'userId' | 'teamId'>

/** A conversation and the threads nested below it. */
async function treeOf(root: TreeRoot): Promise<string[]> {
  return [
    root.sessionId,
    ...(await descendantSessionIds(root.sessionId, {
      userId: root.userId,
      teamId: root.teamId ?? { $exists: false },
    })),
  ]
}

/** The Tasks and the threads nested below them, which an archive of the Tasks took along. */
async function withDescendants(sessionIds: string[]): Promise<string[]> {
  const roots = await agentConversations()
    .find(
      { sessionId: { $in: sessionIds } },
      { projection: { sessionId: 1, userId: 1, teamId: 1 } },
    )
    .toArray()

  const ids: string[] = []

  for (const root of roots) ids.push(...(await treeOf(root)))

  return ids
}

/**
 * Removes the Triggers an archive of these Tasks, and of the threads archived
 * with them, queued. Whatever fails here stays queued for the sweep, which also
 * reclaims their homes.
 */
export async function cleanUpArchived(sessionIds: string[]): Promise<void> {
  await retryArchivedTaskTriggers(await withDescendants(sessionIds))
}

/** Archived turns stopped at once: each opens a connection to a runtime, which may be slow to answer. */
export const ARCHIVE_STOP_CONCURRENCY = 8

/**
 * An archived Task has no one left to read its turn, so one still running is stopped: the
 * runtime ends an agent that does not answer the cancel, and its home is reclaimed after.
 * Only conversations this archive took: a participant hiding a shared Task from their own
 * view leaves the owner's unarchived, and its turn running; a thread archived earlier was
 * stopped then and carries another `archivedAt`. Best effort; a runtime that cannot be
 * reached is the sweep's.
 */
export async function stopArchivedTurns(sessionIds: string[]): Promise<void> {
  // Lazy so importing the cleanup does not pull in the route graph.
  const { stopConversationTurn } = await import('@/routes/agent/run-cancel')
  const roots = await agentConversations()
    .find({ sessionId: { $in: sessionIds }, archivedAt: { $exists: true } })
    .toArray()
  const conversations = (
    await Promise.all(
      roots.map(async (root) =>
        agentConversations()
          .find({ sessionId: { $in: await treeOf(root) }, archivedAt: root.archivedAt })
          .toArray(),
      ),
    )
  ).flat()

  await mapPool(conversations, ARCHIVE_STOP_CONCURRENCY, async (conversation) => {
    await stopConversationTurn(conversation).catch((error: unknown) => {
      // A removed or unshared runtime is out of the owner's reach: expected, not ours to page on.
      const gone = error instanceof AppError && error.code === 'runtime_not_found'

      logError(
        'agent.archive_stop_turn.failed',
        error,
        { session_id: conversation.sessionId },
        gone ? 'warn' : 'error',
      )
    })
  })
}
