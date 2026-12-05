import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'

import { agentConversations } from './shared'

import type { AgentConversation } from './shared'

/** A chat its owner is not in. */
export const ownerAbsent = (
  chat: Pick<AgentConversation, 'userId' | 'participantIds'>,
  ownerId: string,
) => chat.userId !== ownerId && !(chat.participantIds ?? []).includes(ownerId)

/** A Bot a teammate brought into a chat its owner is not in: it answers there only while public (#5683). */
export const guestOf = (
  chat: Pick<AgentConversation, 'userId' | 'participantIds' | 'guestAgentIds'>,
  agentSessionId: string,
  ownerId: string,
) => Boolean(chat.guestAgentIds?.includes(agentSessionId)) && ownerAbsent(chat, ownerId)

/** Whether a Bot is still in any chat a teammate brought it into without its owner. */
export async function guestSomewhere(agentSessionId: string, ownerId: string, teamId: string) {
  const chat = await agentConversations().findOne(
    {
      teamId,
      kind: 'channel',
      agentSessionIds: agentSessionId,
      guestAgentIds: agentSessionId,
      userId: { $ne: ownerId },
      participantIds: { $ne: ownerId },
    },
    { projection: { _id: 1 } },
  )

  return Boolean(chat)
}

/** A guest leaving ends what its owner may read there. */
export async function closeGuestSpan(channelId: string, agentSessionId: string) {
  await agentConversations().updateOne(
    {
      sessionId: channelId,
      guestSpans: { $elemMatch: { agentSessionId, to: { $exists: false } } },
    },
    { $set: { 'guestSpans.$.to': new Date() } },
  )
}

/**
 * Who may bring a Bot into a chat: its owner, or any teammate when the Bot is
 * public (#5683) and its owner is still on the team.
 */
export async function mayAddChannelAgent(agentSessionId: string, userId: string, teamId: string) {
  const agent = await agentConversations().findOne({ sessionId: agentSessionId })

  if (!agent || agent.teamId !== teamId || agent.kind === 'channel')
    throw new AppError(404, 'not_found', 'Agent conversation not found')
  if (agent.userId === userId) return true

  return Boolean(
    agent.public &&
    agent.avatar &&
    !agent.archivedAt &&
    (await getTeamMembership(agent.userId, teamId)),
  )
}
