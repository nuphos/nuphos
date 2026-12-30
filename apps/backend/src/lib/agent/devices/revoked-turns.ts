import { setTimeout } from 'node:timers/promises'

import { agentConversations, liveAttachment } from '@/lib/agent/db/shared'
import { cancelRuntimeTurn } from '@/lib/claude-code-preview/turn-cancel'
import { mapPool } from '@/lib/concurrency'
import { getTeamMembers } from '@/lib/identity'
import { logError } from '@/lib/observability'

import { deviceOwner, revokeBoxStreams } from './box-access'
import { localRuntimeId, localRuntimeUrl, parseLocalRuntimeUrl } from './local-runtime/address'
import { listDevicesGrantedInTeam, listTeamBoxes } from './store'

import type { AgentDevice } from './store'
import type { AgentConversation } from '@/lib/agent/db/shared'
import type { Filter } from 'mongodb'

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

/**
 * Ends every turn in a team about to be deleted, on anyone's computer, then the members' open
 * streams to its computers. It runs first: a deleted team's computers accept no one. The cancels
 * are bounded, so a computer never holds up deletion, and the streams close either way.
 */
export async function stopTeamTurns(teamId: string): Promise<void> {
  const failed = (error: unknown) => {
    logError('agent.revoked_turns.lookup_failed', error, { team_id: teamId }, 'warn')
  }

  try {
    const members = (await getTeamMembers(teamId)).map((member) => member.id)
    const sender = members[0]

    if (!sender) {
      logError('agent.revoked_turns.no_sender', undefined, { team_id: teamId }, 'warn')

      return
    }
    const boxes = await listTeamBoxes(teamId)
    const granted = await listDevicesGrantedInTeam(teamId)

    await Promise.race([
      cancelTurns({ teamId }, teamId, sender).catch(failed),
      setTimeout(10_000, undefined, { ref: false }),
    ])
    await revokeBoxStreams([...boxes, ...granted], members, teamId)
  } catch (error) {
    failed(error)
  }
}

async function stopTurns(devices: AgentDevice[], actorIds: string[], teamId: string) {
  const members = (await getTeamMembers(teamId)).map((member) => member.id)
  const sender = members[0]

  if (!sender) {
    logError('agent.revoked_turns.no_sender', undefined, { team_id: teamId }, 'warn')

    return
  }
  await mapPool(devices, 4, async (device) => {
    const owner = deviceOwner(device)
    // An owner keeps their own computer, unless they are the one who left.
    const lost = actorIds.filter((id) => id !== owner || !members.includes(id))

    if (lost.length === 0) return
    const runtimeId = localRuntimeId({
      userId: device.userId,
      deviceId: device.deviceId,
      provider: 'claude-code',
    })
    // A turn, and what it leaves running, acts as whoever sent it; with none recorded, as the
    // conversation's owner.
    const actor = 'claudeCodePreviewContext.activeTurnUserId'

    await cancelTurns(
      {
        teamId,
        $or: [{ [actor]: { $in: lost } }, { [actor]: { $exists: false }, userId: { $in: lost } }],
        // This computer's id, alone or followed by an agent's own suffix.
        runtimeId: { $regex: `^${runtimeId}(_|$)` },
      },
      teamId,
      sender,
    )
  })
}

/** Cancels the turn of each matching conversation, at its computer, as `sender`. */
async function cancelTurns(
  filter: Filter<AgentConversation>,
  teamId: string,
  sender: string,
): Promise<void> {
  const conversations = await agentConversations()
    .find({ ...filter, 'claudeCodePreview.openabSessionId': { $exists: true } })
    // Running turns first.
    .sort({ 'claudeCodePreviewContext.activeTurnKey': -1 })
    .toArray()

  await mapPool(conversations, 8, async (conversation) => {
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
