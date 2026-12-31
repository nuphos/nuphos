import { setTimeout } from 'node:timers/promises'

import { agentConversations, liveAttachment } from '@/lib/agent/db/shared'
import { onDevice } from '@/lib/agent/deliver-waiting-answers'
import { cancelRuntimeTurn } from '@/lib/claude-code-preview/turn-cancel'
import { mapPool } from '@/lib/concurrency'
import { getMyTeams, getTeamMembers } from '@/lib/identity'
import { logError } from '@/lib/observability'

import { deviceAccess, deviceOwner, revokeBoxStreams } from './box-access'
import { localRuntimeUrl, parseLocalRuntimeUrl } from './local-runtime/address'
import { getAgentDevice, listDevicesGrantedInTeam, listTeamBoxes } from './store'

import type { AgentDevice } from './store'
import type { AgentConversation } from '@/lib/agent/db/shared'
import type { Filter } from 'mongodb'

const ACTIVE_TURN = 'claudeCodePreviewContext.activeTurnKey'
/** Conversations with something to stop. */
const STOPPABLE: Filter<AgentConversation> = {
  $or: [
    { 'claudeCodePreview.openabSessionId': { $exists: true } },
    { [ACTIVE_TURN]: { $exists: true } },
  ],
}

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
      cancelUntilQuiet({}, teamId, sender).catch(failed),
      setTimeout(10_000, undefined, { ref: false }),
    ])
    await revokeBoxStreams([...boxes, ...granted], members, teamId)
  } catch (error) {
    failed(error)
  }
}

/**
 * Ends every turn on a computer its owner is removing. It runs first: a removed computer accepts
 * no one. The cancels are bounded, so a computer never holds up its own removal.
 */
export async function stopDeviceTurns(userId: string, deviceId: string): Promise<void> {
  const failed = (error: unknown) => {
    logError('agent.revoked_turns.lookup_failed', error, { device_id: deviceId }, 'warn')
  }

  try {
    const teamIds = await agentConversations().distinct('teamId', {
      $and: [onDevice(userId, deviceId), STOPPABLE],
    })

    await Promise.race([
      mapPool(teamIds, 4, async (teamId) => {
        if (teamId) await cancelUntilQuiet(onDevice(userId, deviceId), teamId, userId)
      }).catch(failed),
      setTimeout(10_000, undefined, { ref: false }),
    ])
  } catch (error) {
    failed(error)
  }
}

/**
 * A computer that was offline missed the cancel, so it is sent again when it connects: to the
 * turns on it of everyone who may no longer use it, or whose team is gone.
 */
export async function stopRevokedTurns(userId: string, deviceId: string): Promise<void> {
  const device = await getAgentDevice(userId, deviceId)

  if (!device) return
  const held = await agentConversations()
    .find({ ...onDevice(userId, deviceId), 'claudeCodePreview.openabSessionId': { $exists: true } })
    .toArray()

  for (const teamId of new Set(held.map((conversation) => conversation.teamId))) {
    if (!teamId) continue
    const members = new Set((await getTeamMembers(teamId)).map((member) => member.id))
    // A teammate's computer counts only while its owner is still in the team.
    const shared = device.box !== undefined || members.has(device.userId)
    const actors = held
      .filter((conversation) => conversation.teamId === teamId)
      .map((c) => c.claudeCodePreviewContext?.activeTurnUserId ?? c.userId)
    const lost = [...new Set(actors)].filter(
      (id) => !(shared && members.has(id) && deviceAccess(device, id, teamId)),
    )

    // What an earlier connect or change already delivered a cancel for is not sent one again.
    const unsent = { 'claudeCodePreviewContext.revokedStopAt': { $exists: false } }

    if (lost.length) await stopTurns([device], lost, teamId, unsent)
  }
}

async function stopTurns(
  devices: AgentDevice[],
  actorIds: string[],
  teamId: string,
  only?: Filter<AgentConversation>,
) {
  const members = (await getTeamMembers(teamId)).map((member) => member.id)

  await mapPool(devices, 4, async (device) => {
    const owner = deviceOwner(device)
    // An owner keeps their own computer, unless they are the one who left.
    const lost = actorIds.filter((id) => id !== owner || !members.includes(id))

    if (lost.length === 0) return
    // A deleted team admits no one, so the cancel goes in as the computer's owner, through a
    // team they still have.
    const viaTeamId = members[0] ? teamId : (await getMyTeams(device.userId))[0]?.id
    const sender = members[0] ?? device.userId

    if (!viaTeamId) {
      logError('agent.revoked_turns.no_sender', undefined, { team_id: teamId }, 'warn')

      return
    }
    // A turn, and what it leaves running, acts as whoever sent it; with none recorded, as the
    // conversation's owner.
    const actor = 'claudeCodePreviewContext.activeTurnUserId'

    await cancelTurns(
      {
        teamId,
        $and: [
          onDevice(device.userId, device.deviceId),
          {
            $or: [
              { [actor]: { $in: lost } },
              { [actor]: { $exists: false }, userId: { $in: lost } },
            ],
          },
        ],
        ...only,
      },
      viaTeamId,
      sender,
      device,
    )
  })
}

/**
 * For a team or computer about to go away: cancels, then cancels once more what began while the
 * first cancels were on their way.
 */
async function cancelUntilQuiet(
  filter: Filter<AgentConversation>,
  teamId: string,
  sender: string,
): Promise<void> {
  await cancelTurns({ ...filter, teamId }, teamId, sender)
  await cancelTurns(
    { ...filter, teamId, 'claudeCodePreviewContext.revokedStopAt': { $exists: false } },
    teamId,
    sender,
  )
}

/** Cancels the turn of each matching conversation, at its computer, as `sender`. */
async function cancelTurns(
  filter: Filter<AgentConversation>,
  teamId: string,
  sender: string,
  /** When set, only an address on this computer is used. */
  device?: AgentDevice,
): Promise<void> {
  const conversations = await agentConversations()
    .find({ $and: [filter, STOPPABLE] })
    // Running turns first.
    .sort({ [ACTIVE_TURN]: -1 })
    .project<Pick<AgentConversation, 'sessionId'>>({ sessionId: 1 })
    .toArray()

  await mapPool(conversations, 8, async ({ sessionId }) => {
    // Read again: someone who may still use the computer may have sent a turn since the list.
    const current = { ...filter, sessionId }
    const conversation = await agentConversations().findOne(current)

    if (!conversation) return
    const turnKey = conversation.claudeCodePreviewContext?.activeTurnKey

    // Marked before the cancel: a turn still being prepared reads this, as there may be nothing at
    // the runtime to cancel yet.
    if (turnKey)
      await agentConversations().updateOne(
        { ...current, [ACTIVE_TURN]: turnKey },
        { $set: { 'claudeCodePreviewContext.revokedTurnKey': turnKey } },
      )
    // The conversation's own lookup is now refused, so the stored address is used.
    const attachment = liveAttachment(conversation)
    const ref = attachment && parseLocalRuntimeUrl(attachment.runtimeUrl)

    if (!ref) return
    if (device && (ref.userId !== device.userId || ref.deviceId !== device.deviceId)) return
    const endpoint = { url: localRuntimeUrl(ref, teamId, sender), authKey: 'control' }

    try {
      await cancelRuntimeTurn(endpoint, conversation, attachment.openabSessionId, true)
      // The next turn replaces the whole context, and this with it.
      await agentConversations().updateOne(
        // Not a newer turn's context; the cancelled turn may have cleared its key by now.
        { ...current, [ACTIVE_TURN]: { $in: [turnKey ?? null, null] } },
        { $set: { 'claudeCodePreviewContext.revokedStopAt': new Date() } },
      )
    } catch (error) {
      logError('agent.revoked_turns.cancel_failed', error, { session_id: sessionId }, 'warn')
    }
  })
}
