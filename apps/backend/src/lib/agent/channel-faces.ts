import { chatName, isBotChat } from './db/archive'
import { isBotDm } from './db/bot-dm'
import { listChannelAgents } from './db/channel-agents'
import { conversationParticipantIds } from './db/participants'
import { agentMessages } from './db/shared'
import { parseMessageMetadata } from './message-metadata'
import { perTranscript } from './per-transcript'

import type { AgentConversation } from './db/shared'

/** A member a chat's icon shows: a person, or an agent by its session. */
export type ChannelFace = {
  id: string
  name: string
  avatarURL?: string
  agent?: { avatar?: string; avatarBackground?: string; provider?: string }
}

type Person = { id: string; name: string; avatarURL?: string }

// The design system's group icon clusters up to three members.
const FACES = 3
// Enough recent posts to find who spoke last.
const RECENT_POSTS = 20

/** Who wrote the newest posts, latest first. */
const recentSpeakers = perTranscript(async (chat) => {
  const posts = await agentMessages()
    .find({ sessionId: chat.sessionId, userId: chat.userId })
    .sort({ index: -1 })
    .limit(RECENT_POSTS)
    .project<{ metadata?: unknown }>({ _id: 0, metadata: 1 })
    .toArray()

  return posts.flatMap((post) => parseMessageMetadata(post.metadata)?.sender.id ?? [])
})

/**
 * A chat's members other than the viewer, as iMessage orders them: whoever
 * spoke last first, then the rest in the order they joined.
 */
export async function channelMembers(
  channel: Pick<
    AgentConversation,
    | 'sessionId'
    | 'userId'
    | 'teamId'
    | 'participantIds'
    | 'agentSessionIds'
    | 'kind'
    | 'external'
    | 'group'
    | 'botToBot'
    | 'transcriptUpdatedAt'
  >,
  viewerId: string,
  people: Map<string, Person>,
): Promise<ChannelFace[]> {
  const [agents, spoke] = await Promise.all([listChannelAgents(channel), recentSpeakers(channel)])
  const members = new Map<string, ChannelFace>()

  for (const agent of agents)
    members.set(agent.sessionId, {
      id: agent.sessionId,
      name: agent.title,
      agent: {
        avatar: agent.avatar,
        ...(agent.avatarBackground ? { avatarBackground: agent.avatarBackground } : {}),
        provider: agent.provider,
      },
    })
  for (const id of isBotDm(channel) ? [] : conversationParticipantIds(channel)) {
    const person = people.get(id)

    if (person)
      members.set(id, {
        id,
        name: person.name,
        ...(person.avatarURL ? { avatarURL: person.avatarURL } : {}),
      })
  }
  members.delete(viewerId)
  const order = new Set([...spoke.filter((id) => members.has(id)), ...members.keys()])

  return [...order].flatMap((id) => members.get(id) ?? [])
}

/**
 * What a chat's list row and detail carry for the viewer: the `faces` of its
 * icon and, when no one named it, a `title` of everyone else in it. The name
 * is the viewer's own view, so it is never stored. A Bot's own chat is always
 * named after the Bot, so renaming the Bot renames it. Other conversations carry neither.
 */
export async function channelFacesField(
  conversation: Parameters<typeof channelMembers>[0] &
    Pick<AgentConversation, 'kind' | 'group' | 'groupPhoto'> & { title?: string },
  viewerId: string,
  people: Map<string, Person>,
): Promise<{ faces?: ChannelFace[]; title?: string; groupPhoto?: string }> {
  if (conversation.kind !== 'channel') return {}
  const members = await channelMembers(conversation, viewerId, people)

  const agents = members.filter((member) => member.agent)
  // A single Bot identifies the chat even after its human collaborators reply.
  const faces =
    agents.length === 1 ? [...agents, ...members.filter((member) => !member.agent)] : members

  return {
    faces: faces.slice(0, FACES),
    ...(!isBotChat(conversation) &&
      conversation.groupPhoto &&
      conversationParticipantIds(conversation).includes(viewerId) && {
        groupPhoto: conversation.groupPhoto,
      }),
    ...(chatName(conversation)
      ? {}
      : {
          // Alone in it, the viewer sees their own name rather than none.
          title:
            members.length > 0
              ? members
                  .map((member) => member.name)
                  .sort((a, b) => a.localeCompare(b))
                  .join(', ')
              : (people.get(viewerId)?.name ?? ''),
        }),
  }
}
