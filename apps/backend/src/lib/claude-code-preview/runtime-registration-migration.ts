import { updateConversationSettings } from '@/lib/agent/db/settings-history'
import { agentConversations } from '@/lib/agent/db/shared'
import { logEvent } from '@/lib/observability'
import { teamRuntimeFallbacks } from '@/models'

import { revokePairedBinding } from './runtime-pairing-client'
import { runtimes } from './runtime-registry'

/**
 * Removes every runtime a team registered by address (#5848), together with what pointed at it,
 * so a conversation never resolves to a runtime that is gone. A conversation that ran on one goes
 * back to the state of a conversation nothing has placed yet: its next turn takes its owner's
 * default agent, as a new one does. Computers that joined (`device`) are untouched.
 *
 * Idempotent: the references go first, so a pass that stopped midway is finished by the next one,
 * and a pass with nothing registered writes nothing.
 */
export async function removeRegisteredRuntimes(): Promise<void> {
  const registered = await runtimes()
    .find({ device: { $exists: false } })
    .toArray()

  if (registered.length === 0) return
  const ids = registered.map((runtime) => runtime._id)
  // A joined computer may sit at the same address, and what pins to it stays.
  const kept = new Set(
    (
      await runtimes()
        .find({ device: { $exists: true } }, { projection: { url: 1 } })
        .toArray()
    ).map((runtime) => runtime.url),
  )
  // Scoped by team so both branches use an index, and one team's address is not another's.
  const pinned = await agentConversations()
    .find(
      {
        $or: registered.flatMap((runtime) => [
          { teamId: runtime.teamId, runtimeId: runtime._id },
          ...(kept.has(runtime.url)
            ? []
            : [{ teamId: runtime.teamId, 'claudeCodePreview.runtimeUrl': runtime.url }]),
        ]),
      },
      { projection: { sessionId: 1 } },
    )
    .toArray()

  // The one writer of a conversation's agent settings, so each move is recorded.
  for (const { sessionId } of pinned) {
    await updateConversationSettings(
      { sessionId },
      { $unset: { runtimeId: '', runtimeLabel: '', agentRuntime: '', claudeCodePreview: '' } },
      { actorId: 'system', via: 'runtime_move' },
    )
  }
  const fallbacks = await teamRuntimeFallbacks().deleteMany({
    $or: [{ runtimeId: { $in: ids } }, { fallbackRuntimeId: { $in: ids } }],
  })
  const removed = await runtimes().deleteMany({ _id: { $in: ids } })

  // The rows are gone; the binding on the runtime's side is revoked while we still hold its key.
  await Promise.all(registered.map((runtime) => revokePairedBinding(runtime)))
  logEvent('info', 'backend.migration.registered_runtimes_removed', {
    runtimes: registered.map((runtime) => ({ id: runtime._id, teamId: runtime.teamId })),
    unpinnedConversations: pinned.length,
    deletedFallbacks: fallbacks.deletedCount,
    deletedRuntimes: removed.deletedCount,
  })
}
