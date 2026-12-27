import { api } from '../../api'
import { t } from '../../i18n'
import { announceChatArchived } from '../../lib/chatArchiveEvents'
import { forgetSessionVisits } from '../../lib/sessionHistory'
import { ownAgents } from '../channels/channelShared'

import { announceTimelineChange } from './panel/timelineEvents'

import type { Pickable } from './PersonFace'
import type { AgentConversationParticipant, ChannelAgent } from '../../api/agent-types'
import type { TeamDirectoryMember } from '../../api/bot-directory-types'
import type { ConversationAccessState } from '../../api/window-session-access'

/** A channel's agents as the Share card's people; the viewer may take out their own, or any if they own the channel. */
export function agentPeople(
  agents: ChannelAgent[],
  viewerId: string,
  channelOwnerId: string,
): AgentConversationParticipant[] {
  return agents.map((agent) => ({
    id: agent.sessionId,
    name: agent.title,
    email: '',
    isOwner: false,
    role: 'reply',
    agent: {
      avatar: agent.avatar,
      avatarBackground: agent.avatarBackground,
      removable: agent.ownerId === viewerId || channelOwnerId === viewerId,
      ...(agent.presence ? { presence: agent.presence } : {}),
    },
  }))
}

/** The viewer's own agents that are not in the channel yet, as teammates to pick. */
export function addableAgents(
  teamId: string,
  viewerId: string,
  agents: ChannelAgent[],
): Pickable[] {
  const inChannel = new Set(agents.map((agent) => agent.sessionId))

  // A chat holds people and Bots; a Task speaks through the Bot above it.
  return ownAgents(teamId, viewerId)
    .filter((agent) => agent.avatar && !inChannel.has(agent.sessionId))
    .map((agent) => ({
      id: agent.sessionId,
      name: agent.title || t('Untitled task'),
      email: '',
      agent: {
        avatar: agent.avatar,
        avatarBackground: agent.avatarBackground,
        provider: agent.agentRuntime,
      },
    }))
}

/**
 * Teammates' public Bots that are not in the channel yet, as Bots to pick, each named
 * with its owner. The viewer's own Bots are `addableAgents`; a private Bot is never listed.
 */
export function teammateBots(
  directory: TeamDirectoryMember[] | undefined,
  viewerId: string,
  agents: ChannelAgent[],
): Pickable[] {
  const inChannel = new Set(agents.map((agent) => agent.sessionId))

  return (directory ?? [])
    .filter((member) => member.id !== viewerId)
    .flatMap((member) =>
      member.bots
        .filter((bot) => bot.public && !inChannel.has(bot.sessionId))
        .map((bot) => ({
          id: bot.sessionId,
          name: `${bot.name} · ${member.name}`,
          email: member.email,
          agent: { avatar: bot.avatar, teammate: true },
        })),
    )
}

/** Takes people out of a session, a channel's agents by their own route; each person's answer is the new state. */
export async function removePeople(
  people: { id: string; agent?: unknown }[],
  at: {
    sessionId: string
    teamId: string
    apply: (state: ConversationAccessState) => void
    onAgentsChange?: () => void
  },
): Promise<void> {
  for (const { id, agent } of people) {
    if (agent) {
      await api.agentRemoveChannelAgent(at.sessionId, at.teamId, id)
      at.onAgentsChange?.()
    } else at.apply(await api.agentRemoveConversationParticipant(at.sessionId, at.teamId, id))
  }
  announceTimelineChange(at.sessionId)
}

/** The viewer takes themselves out; the session leaves their lists and tabs as an archived one does. */
export async function leaveSession(sessionId: string, teamId: string, viewerId: string) {
  await api.agentRemoveConversationParticipant(sessionId, teamId, viewerId)
  forgetSessionVisits(viewerId, teamId, [sessionId])
  announceChatArchived({ sessionId, teamId })
}
