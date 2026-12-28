import { agentConversations, liveAttachment } from '@/lib/agent/db/shared'
import { cancelRuntimeTurn } from '@/lib/claude-code-preview/turn-cancel'
import { mapPool } from '@/lib/concurrency'
import { getTeamMembers } from '@/lib/identity'
import { logError } from '@/lib/observability'

import { deviceOwner, revokeBoxStreams } from './box-access'
import { localRuntimeId, localRuntimeUrl, parseLocalRuntimeUrl } from './local-runtime/address'

import type { AgentDevice } from './store'

/**
 * Ends what people who lost a computer have on it: their open streams and their running turns.
 * The cancel goes as a current team member: the computer's tunnel accepts no one else.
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
  const members = (await getTeamMembers(teamId)).map((member) => member.id)
  const sender = members[0]

  if (!sender) {
    logError('agent.revoked_turns.no_sender', undefined, { team_id: teamId }, 'warn')

    return
  }
  for (const device of devices) {
    const owner = deviceOwner(device)
    // An owner keeps their own computer, unless they are the one who left.
    const lost = actorIds.filter((id) => id !== owner || !members.includes(id))

    if (lost.length === 0) continue
    const runtimeId = localRuntimeId({
      userId: device.userId,
      deviceId: device.deviceId,
      provider: 'claude-code',
    })
    // A turn acts as whoever sent it; with none recorded, as the conversation's owner.
    const actor = 'claudeCodePreviewContext.activeTurnUserId'
    const conversations = await agentConversations()
      .find({
        teamId,
        $or: [{ [actor]: { $in: lost } }, { [actor]: { $exists: false }, userId: { $in: lost } }],
        // This computer's id, alone or followed by an agent's own suffix.
        runtimeId: { $regex: `^${runtimeId}(_|$)` },
        'claudeCodePreview.openabSessionId': { $exists: true },
      })
      .toArray()

    await mapPool(conversations, 4, async (conversation) => {
      // The conversation's own lookup is now refused, so the stored address is used.
      const attachment = liveAttachment(conversation)
      const ref = attachment && parseLocalRuntimeUrl(attachment.runtimeUrl)

      if (!ref) return
      const endpoint = { url: localRuntimeUrl(ref, teamId, sender), authKey: 'control' }

      await cancelRuntimeTurn(endpoint, conversation, attachment.openabSessionId).catch(
        (error: unknown) => {
          logError(
            'agent.revoked_turns.cancel_failed',
            error,
            { session_id: conversation.sessionId },
            'warn',
          )
        },
      )
    })
  }
}
