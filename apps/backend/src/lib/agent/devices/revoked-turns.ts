import { agentConversations } from '@/lib/agent/db/shared'
import { cancelConversationRuntime } from '@/lib/claude-code-preview/session-execution-state'
import { mapPool } from '@/lib/concurrency'
import { logError } from '@/lib/observability'

import { deviceOwner, revokeBoxStreams } from './box-access'
import { localRuntimeId } from './local-runtime/address'

import type { AgentDevice } from './store'

/**
 * Ends what people who lost a computer have on it: their open streams and their running turns.
 * The cancel goes as the owner, who can still reach the computer.
 */
export async function revokeComputerUse(
  devices: AgentDevice[],
  actorIds: string[],
  teamId?: string,
): Promise<void> {
  await revokeBoxStreams(devices, actorIds, teamId)
  // Not awaited: the person changing access never waits on a computer.
  if (teamId)
    void stopTurns(devices, actorIds, teamId).catch((error: unknown) => {
      logError('agent.revoked_turns.lookup_failed', error, { team_id: teamId }, 'warn')
    })
}

async function stopTurns(devices: AgentDevice[], actorIds: string[], teamId: string) {
  for (const device of devices) {
    const owner = deviceOwner(device)
    const lost = actorIds.filter((id) => id !== owner)

    if (lost.length === 0) continue
    const runtimeId = localRuntimeId({
      userId: device.userId,
      deviceId: device.deviceId,
      provider: 'claude-code',
    })
    const conversations = await agentConversations()
      .find({
        teamId,
        userId: { $in: lost },
        // This computer's id, alone or followed by an agent's own suffix.
        runtimeId: { $regex: `^${runtimeId}(_|$)` },
        'claudeCodePreview.openabSessionId': { $exists: true },
      })
      .toArray()

    await mapPool(conversations, 4, async (conversation) => {
      await cancelConversationRuntime(conversation, owner).catch((error: unknown) => {
        logError(
          'agent.revoked_turns.cancel_failed',
          error,
          { session_id: conversation.sessionId },
          'warn',
        )
      })
    })
  }
}
