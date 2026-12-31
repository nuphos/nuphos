import { getTeamMembers } from '@/lib/identity'
import { logError } from '@/lib/observability'
import { notificationIdentity } from '@/lib/push/notification-identity'
import { notifyNudge } from '@/lib/push/notify'
import { conversationTitle, plainText, truncate } from '@/lib/push/turn-outcome'
import { readingWatchers } from '@/lib/push/watchers'
import { shownText } from '@/lib/secrets/shown-text'

import { channelFacesField } from './channel-faces'
import { chatName } from './db/archive'
import { isBotDm } from './db/bot-dm'
import { inviteConversationParticipants } from './db/participants'
import { agentConversations } from './db/shared'
import { canReplyIn } from './devices/conversation-computer'
import { senderLabel } from './message-metadata'

import type { AgentConversation } from './db'
import type { MessageMention, MessageMetadata } from './message-metadata'

/** More than a message can sensibly address; the rest are dropped. */
const MAX_MENTIONS = 20
const PUSH_BODY_CHARS = 180
const PUSH_NAME_CHARS = 60

/** What the composer's chip says for a member, and so what `@…` the text carries. */
export const mentionName = (member: { name?: string; email?: string }) =>
  member.name || member.email || ''

/**
 * The ids the composer claims it mentioned, narrowed to the team's members and
 * named by the server, so the stored metadata never carries a client's names.
 */
export async function resolveMentions(
  teamId: string | undefined,
  claimed: unknown,
  authorId?: string,
): Promise<MessageMention[]> {
  if (!teamId || !Array.isArray(claimed)) return []
  // An id, or a chip as the composer previews it; only the id is taken from it.
  const ids = new Set(
    claimed.flatMap((item: unknown) => {
      const id = typeof item === 'string' ? item : (item as { id?: unknown } | null)?.id

      return typeof id === 'string' && id !== authorId ? [id] : []
    }),
  )

  if (ids.size === 0) return []
  const members = await getTeamMembers(teamId)

  return members
    .filter((member) => ids.has(member.id) && mentionName(member))
    .slice(0, MAX_MENTIONS)
    .map((member) => ({ id: member.id, displayName: mentionName(member) }))
}

/** An agent's post has no chips: who its `@Name` text names among the team. */
async function textMentions(teamId: string, text: string): Promise<string[]> {
  if (!text.includes('@')) return []

  return (await getTeamMembers(teamId)).flatMap((member) => {
    const name = mentionName(member)

    return name && text.includes(`@${name}`) ? [member.id] : []
  })
}

type Mentioning = { id: string; text: string; metadata: MessageMetadata }

/**
 * Who this message @mentions among the conversation's people: each gets a push
 * now, and keeps an Inbox entry until they speak there or, in a channel, read it.
 * Someone who cannot reply there could never clear it, so they get the push alone.
 * Returns whom it pushed.
 */
export async function noteMentions(
  conversation: AgentConversation & { teamId: string },
  message: Mentioning,
): Promise<string[]> {
  const { sender } = message.metadata
  const author = sender.type === 'user' ? sender.id : undefined
  const people = new Set([conversation.userId, ...(conversation.participantIds ?? [])])
  const claimed =
    message.metadata.mentions?.map((mention) => mention.id) ??
    (await textMentions(conversation.teamId, message.text))
  const mentioned = [...new Set(claimed)].filter((id) => people.has(id) && id !== author)

  if (mentioned.length === 0 && !author) return mentioned
  const replies = await Promise.all(mentioned.map((id) => canReplyIn(conversation, id)))
  const inbox = mentioned.filter((_, index) => replies[index])
  const at = new Date()
  // Whoever speaks or is mentioned has a Task they archived for themselves back.
  const unarchived = [...mentioned, ...(author ? [author] : [])].map(
    (id) => [`memberArchivedAt.${id}`, ''] as const,
  )

  await agentConversations().updateOne(
    { sessionId: conversation.sessionId },
    {
      ...(inbox.length > 0
        ? {
            $set: Object.fromEntries(
              inbox.map((id) => [`mentions.${id}`, { messageId: message.id, at }]),
            ),
          }
        : {}),
      $unset: Object.fromEntries([
        ...unarchived,
        ...(author ? [[`mentions.${author}`, ''] as const] : []),
      ]),
    },
  )
  if (mentioned.length === 0) return mentioned
  // An unnamed chat's name is each reader's own view; the push goes to all of them alike.
  const name = chatName(conversation)
  const where = name ? ` in ${name}` : ''

  notifyNudge(mentioned, {
    sessionId: conversation.sessionId,
    teamId: conversation.teamId,
    title: `${senderLabel(sender)} mentioned you${where}`,
    body: (await shownText(message.text)).slice(0, PUSH_BODY_CHARS),
    mention: true,
  })

  return mentioned
}

/** The poster's face on an alert that opens a channel: mutable-content wakes the iOS extension that draws it. */
export const botFace = (bot: Parameters<typeof notificationIdentity>[0] | null) =>
  bot ? { speaker: notificationIdentity(bot), aps: { 'mutable-content': 1 } } : {}

/**
 * A channel post's pushes: the people it @mentions, and for an agent's post the
 * other people watching the channel, except in a Bot DM. channel_post is where a channel-woken turn
 * speaks, so its end pushes nothing (see `runEnded`). The post is stored by
 * now, so a failure here is logged and never fails the post.
 */
export async function notePost(
  channel: AgentConversation & { teamId: string },
  post: Mentioning,
  byAgent: boolean,
): Promise<void> {
  // A Slack channel's people are in Slack, which tells them itself (#3702).
  if (channel.external) return
  try {
    const mentioned = await noteMentions(channel, post)

    // A Bot DM is the Bots' own: only a mention of its owner reaches them.
    if (!byAgent || isBotDm(channel)) return
    const bot = await agentConversations().findOne({ sessionId: post.metadata.sender.id })

    // A nudge still alerts someone who cannot read the conversation, so they are left out here.
    const watching = (await readingWatchers(channel)).filter((id) => !mentioned.includes(id))

    notifyNudge(watching, {
      sessionId: channel.sessionId,
      teamId: channel.teamId,
      title: senderLabel(post.metadata.sender),
      ...(chatName(channel) ? { subtitle: chatName(channel) } : {}),
      body: truncate(plainText(await shownText(post.text))) || 'File',
      ...botFace(bot),
    })
  } catch (error) {
    logError('agent.channel.post_notify_failed', error, { channel_id: channel.sessionId })
  }
}

/**
 * Bring teammates into a conversation on someone's behalf. Each person actually
 * added gets an entry kept like a mention's, so their desktop announces the invite,
 * and a push that says the same.
 */
export async function inviteToConversation(
  teamId: string,
  sessionId: string,
  actorId: string,
  userIds: readonly string[],
): Promise<AgentConversation | null> {
  if (userIds.length === 0) return await agentConversations().findOne({ sessionId })
  const members = await getTeamMembers(teamId)
  const actor = members.find((member) => member.id === actorId)
  const name = (actor && mentionName(actor)) || 'Someone'

  const { conversation, added } = await inviteConversationParticipants(
    sessionId,
    { id: actorId, name },
    userIds,
  )

  // Not awaited: the caller has the invite, and need not wait for each person's push.
  if (conversation) void pushInvites({ ...conversation, teamId }, name, added, members)

  return conversation
}

/** The invite is stored by now, so a failure here is logged and never fails it. */
async function pushInvites(
  conversation: AgentConversation & { teamId: string },
  inviter: string,
  added: string[],
  members: Awaited<ReturnType<typeof getTeamMembers>>,
): Promise<void> {
  try {
    const people = new Map(members.map((member) => [member.id, member]))

    for (const id of added) {
      // An unnamed chat is called by everyone but the reader, as in their Inbox.
      const { title } = chatName(conversation)
        ? conversation
        : await channelFacesField(conversation, id, people)
      const chat = truncate(title || conversationTitle(conversation), PUSH_NAME_CHARS)

      notifyNudge([id], {
        sessionId: conversation.sessionId,
        teamId: conversation.teamId,
        // Android apps without group titles show only the body, so it says it all.
        title: chat,
        body: `${inviter} invited you to ${chat}`,
        invite: true,
      })
    }
  } catch (error) {
    logError('agent.invite.notify_failed', error, { conversation_id: conversation.sessionId })
  }
}
