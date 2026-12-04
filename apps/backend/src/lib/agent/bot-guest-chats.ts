import { getTeamMembers } from '@/lib/identity'

import { postText } from './db/channels'
import { agentConversations, agentMessages } from './db/shared'
import { parseMessageMetadata } from './message-metadata'

const MAX_CHATS = 200
const MAX_MESSAGES = 1000

export type GuestChatSummary = {
  sessionId: string
  /** Whether it started as a group chat, and its name if it has one. */
  group: boolean
  title: string
  user: { id: string; name: string; email: string; avatarURL: string }
  lastActiveAt: string
  messageCount: number
  archived: boolean
}

export type GuestChatMessage = {
  index: number
  sender: { type: string; id: string; name: string } | null
  sentAt: string | null
  text: string
}

/** The owner's Bot, or null: only its owner audits it. */
function ownedBot(botId: string, ownerId: string, teamId: string) {
  return agentConversations().findOne(
    {
      sessionId: botId,
      userId: ownerId,
      teamId,
      kind: { $ne: 'channel' },
      avatar: { $exists: true },
    },
    { projection: { sessionId: 1 } },
  )
}

/**
 * The chats teammates brought a Bot into without its owner, direct or group, which its
 * owner may read but not write in (#5683). One stays listed after the Bot leaves it,
 * until its owner joins.
 */
const teammateChats = (botId: string, ownerId: string, teamId: string) => ({
  teamId,
  kind: 'channel' as const,
  guestAgentIds: botId,
  userId: { $ne: ownerId },
  participantIds: { $ne: ownerId },
})

/** Who brought the owner's Bot into a chat, newest first; null when it is not their Bot. */
export async function botGuestChats(
  botId: string,
  ownerId: string,
  teamId: string,
): Promise<GuestChatSummary[] | null> {
  if (!(await ownedBot(botId, ownerId, teamId))) return null
  const chats = await agentConversations()
    .find(teammateChats(botId, ownerId, teamId))
    .sort({ lastActiveAt: -1 })
    .limit(MAX_CHATS)
    .toArray()
  // Someone who has left the team is still named in what they wrote.
  const members = new Map(
    (await getTeamMembers(teamId, { includeRemoved: true })).map((member) => [member.id, member]),
  )

  return chats.map((chat) => {
    const member = members.get(chat.userId)

    return {
      sessionId: chat.sessionId,
      group: Boolean(chat.group),
      title: chat.title,
      user: {
        id: chat.userId,
        name: member?.name ?? '',
        email: member?.email ?? '',
        avatarURL: member?.avatarURL ?? '',
      },
      lastActiveAt: chat.lastActiveAt.toISOString(),
      messageCount: chat.messageCount,
      archived: Boolean(chat.archivedAt),
    }
  })
}

/** One such chat as it was written, oldest first; null when it is not one of them. */
export async function botGuestChatMessages(
  botId: string,
  ownerId: string,
  teamId: string,
  chatId: string,
): Promise<GuestChatMessage[] | null> {
  if (!(await ownedBot(botId, ownerId, teamId))) return null
  const chat = await agentConversations().findOne({
    ...teammateChats(botId, ownerId, teamId),
    sessionId: chatId,
  })

  if (!chat) return null
  const docs = await agentMessages()
    .find({ sessionId: chatId, userId: chat.userId })
    .sort({ index: 1 })
    .limit(MAX_MESSAGES)
    .toArray()

  return docs.map((doc) => {
    const metadata = parseMessageMetadata(doc.metadata)

    return {
      index: doc.index,
      sender: metadata
        ? {
            type: metadata.sender.type,
            id: metadata.sender.id,
            name: metadata.sender.displayName ?? '',
          }
        : null,
      sentAt: metadata?.sentAt ?? null,
      text: postText(doc.parts),
    }
  })
}
