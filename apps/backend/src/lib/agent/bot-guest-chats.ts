import { getTeamMembers } from '@/lib/identity'

import { isBotDm } from './db/bot-dm'
import { listChannelAgents } from './db/channel-agents'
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
  /** Opened by a Bot with a teammate's Bot alone: it reads as the Bots, not as a person. */
  botToBot: boolean
  /** The Bots in it, by name; only a Bot-to-Bot chat names them. */
  bots: string[]
  /** Opened by the owner's own Bot, which they may read whole, not only what a guest Bot saw. */
  own: boolean
}

export type GuestChatMessage = {
  index: number
  /**
   * Who wrote it, with their face: a person's photo (empty when they have none), and for a
   * Bot its picked or derived face and tint, which the roster may not hold for a teammate's private Bot.
   */
  sender: {
    type: string
    id: string
    name: string
    avatarURL: string
    avatar?: string
    avatarBackground?: string
  } | null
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

/**
 * The Bot DMs of the owner's own Bot, with a teammate's Bot or their own, which the owner is behind and
 * may read whole. They are not in the owner's chat list: this is where they read them.
 */
const ownBotChats = (botId: string, ownerId: string, teamId: string) => ({
  teamId,
  kind: 'channel' as const,
  userId: ownerId,
  botToBot: true as const,
  agentSessionIds: botId,
})

const chatsOf = (botId: string, ownerId: string, teamId: string) => ({
  $or: [teammateChats(botId, ownerId, teamId), ownBotChats(botId, ownerId, teamId)],
})

const spansOf = (chat: AgentConversation, botId: string) =>
  (chat.guestSpans ?? []).filter((span) => span.agentSessionId === botId)

/** Still there, the chat's own last activity; gone, no later than it left. */
function lastSeen(chat: AgentConversation, spans: GuestSpan[]) {
  if (spans.some((span) => !span.to)) return chat.lastActiveAt
  const left = Math.max(...spans.map((span) => span.to!.getTime()))

  return new Date(Math.min(left, chat.lastActiveAt.getTime()))
}

/** The names of the Bots in these chats, by session. */
async function botNames(chats: AgentConversation[]) {
  const ids = [...new Set(chats.filter(isBotDm).flatMap((chat) => chat.agentSessionIds ?? []))]
  const bots = ids.length
    ? await agentConversations()
        .find({ sessionId: { $in: ids } }, { projection: { sessionId: 1, title: 1 } })
        .toArray()
    : []

  return new Map(bots.map((bot) => [bot.sessionId, bot.title]))
}

/** The team's members by id; someone who has left the team is still named in what they wrote. */
async function membersOf(teamId: string) {
  return new Map(
    (await getTeamMembers(teamId, { includeRemoved: true })).map((member) => [member.id, member]),
  )
}

/** Who brought the owner's Bot into a chat, newest first; null when it is not their Bot. */
export async function botGuestChats(
  botId: string,
  ownerId: string,
  teamId: string,
): Promise<GuestChatSummary[] | null> {
  if (!(await ownedBot(botId, ownerId, teamId))) return null
  const chats = await agentConversations()
    .find(chatsOf(botId, ownerId, teamId))
    .sort({ lastActiveAt: -1 })
    .limit(MAX_CHATS)
    .toArray()
  const members = await membersOf(teamId)
  const botTitles = await botNames(chats)

  return chats.map((chat) => {
    const member = members.get(chat.userId)
    const own = chat.userId === ownerId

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
      lastActiveAt: (own ? chat.lastActiveAt : lastSeen(chat, spansOf(chat, botId))).toISOString(),
      archived: Boolean(chat.archivedAt),
      botToBot: isBotDm(chat),
      bots: isBotDm(chat)
        ? (chat.agentSessionIds ?? []).flatMap((id) => botTitles.get(id) ?? [])
        : [],
      own,
    }
  })
}

/** One such chat's newest messages, oldest first; null when it is not one of them. */
export async function botGuestChatMessages(
  botId: string,
  ownerId: string,
  teamId: string,
  chatId: string,
): Promise<GuestChatMessage[] | null> {
  if (!(await ownedBot(botId, ownerId, teamId))) return null
  const chat = await agentConversations().findOne({
    ...chatsOf(botId, ownerId, teamId),
    sessionId: chatId,
  })

  if (!chat) return null
  const docs = await agentMessages()
    .find({
      sessionId: chatId,
      userId: chat.userId,
      // Its owner's own Bot's chat is read whole; a guest's, only while it was there.
      ...(chat.userId === ownerId
        ? {}
        : {
            $or: spansOf(chat, botId).map((span) => ({
              createdAt: { $gte: span.from, ...(span.to ? { $lt: span.to } : {}) },
            })),
          }),
    })
    .sort({ index: -1 })
    .limit(MAX_MESSAGES)
    .toArray()

  docs.reverse()

  const parsed = docs.map((doc) => ({ doc, metadata: parseMessageMetadata(doc.metadata) }))
  const botIds = [
    ...new Set(
      parsed.flatMap(({ metadata }) =>
        metadata?.sender.type === 'agent' ? [metadata.sender.id] : [],
      ),
    ),
  ]
  const [members, bots] = await Promise.all([
    membersOf(teamId),
    listChannelAgents({ agentSessionIds: botIds, teamId }),
  ])
  const faces = new Map(bots.map((bot) => [bot.sessionId, bot]))

  return parsed.map(({ doc, metadata }) => {
    const face = metadata?.sender.type === 'agent' ? faces.get(metadata.sender.id) : undefined

    return {
      index: doc.index,
      sender: metadata
        ? {
            type: metadata.sender.type,
            id: metadata.sender.id,
            name: metadata.sender.displayName ?? '',
            avatarURL:
              metadata.sender.type === 'user'
                ? (members.get(metadata.sender.id)?.avatarURL ?? '')
                : '',
            ...(face ? { avatar: face.avatar } : {}),
            ...(face?.avatarBackground ? { avatarBackground: face.avatarBackground } : {}),
          }
        : null,
      sentAt: metadata?.sentAt ?? null,
      text: postText(doc.parts),
    }
  })
}
