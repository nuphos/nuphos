import { getTeamMembers } from '@/lib/identity'

import { postText } from './db/channels'
import { agentConversations, agentMessages } from './db/shared'
import { parseMessageMetadata } from './message-metadata'

import type { GuestSpan } from './db/channels'
import type { AgentConversation } from './db/shared'

const MAX_CHATS = 200
const MAX_MESSAGES = 1000

export type GuestChatSummary = {
  sessionId: string
  /** Whether it started as a group chat, and its name if it has one. */
  group: boolean
  title: string
  user: { id: string; name: string; email: string; avatarURL: string }
  /** Its last activity, or when the Bot left it if that was earlier. */
  lastActiveAt: string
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
 * owner may read but not write in (#5683), until they join. Only what was posted while
 * the Bot was there: it saw that much, and its owner sees no more.
 */
const teammateChats = (botId: string, ownerId: string, teamId: string) => ({
  teamId,
  kind: 'channel' as const,
  'guestSpans.agentSessionId': botId,
  userId: { $ne: ownerId },
  participantIds: { $ne: ownerId },
})

const spansOf = (chat: AgentConversation, botId: string) =>
  (chat.guestSpans ?? []).filter((span) => span.agentSessionId === botId)

/** Still there, the chat's own last activity; gone, no later than it left. */
function lastSeen(chat: AgentConversation, spans: GuestSpan[]) {
  if (spans.some((span) => !span.to)) return chat.lastActiveAt
  const left = Math.max(...spans.map((span) => span.to!.getTime()))

  return new Date(Math.min(left, chat.lastActiveAt.getTime()))
}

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
      lastActiveAt: lastSeen(chat, spansOf(chat, botId)).toISOString(),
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
    .find({
      sessionId: chatId,
      userId: chat.userId,
      $or: spansOf(chat, botId).map((span) => ({
        createdAt: { $gte: span.from, ...(span.to ? { $lt: span.to } : {}) },
      })),
    })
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
