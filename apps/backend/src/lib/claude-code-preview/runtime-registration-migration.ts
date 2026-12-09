import { updateConversationSettings } from '@/lib/agent/db/settings-history'
import { agentConversations } from '@/lib/agent/db/shared'
import { logEvent } from '@/lib/observability'
import { teamRuntimeFallbacks } from '@/models'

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
    .find({ device: { $exists: false } }, { projection: { _id: 1, url: 1 } })
    .toArray()

  if (registered.length === 0) return
  const ids = registered.map((runtime) => runtime._id)
  const urls = registered.map((runtime) => runtime.url)

  const pinned = await agentConversations()
    .find(
      { $or: [{ runtimeId: { $in: ids } }, { 'claudeCodePreview.runtimeUrl': { $in: urls } }] },
      { projection: { sessionId: 1 } },
    )
    .toArray()

  // The one writer of a conversation's agent settings, so each move is recorded.
  for (const { sessionId } of pinned) {
    await updateConversationSettings(
      { sessionId },
      { $unset: { runtimeId: '', runtimeLabel: '', agentRuntime: '', claudeCodePreview: '' } },
      { actorId: 'system', via: 'runtime_fallback', reason: 'offline' },
    )
  }
  await teamRuntimeFallbacks().deleteMany({
    $or: [{ runtimeId: { $in: ids } }, { fallbackRuntimeId: { $in: ids } }],
  })
  await runtimes().deleteMany({ _id: { $in: ids } })

  logEvent('info', 'backend.migration.registered_runtimes_removed', { runtimes: registered.length })
}
