import { randomUUID } from 'node:crypto'

import { agentConversations, agentMessages } from '@/lib/agent/db'
import { assertBot } from '@/lib/agent/db/bot-membership'
import { shownText } from '@/lib/secrets/shown-text'
import { setSlackChannelExternalChat } from '@/lib/slack/agent-bot'

import type { SlackChannelMapping } from '@/lib/slack/agent-bot'

/**
 * A connected channel's hidden record (#3702): what its Bots read and post
 * there. Made on first connect, kept while the channel stays connected, and
 * deleted with its messages when an admin disconnects it.
 * Nobody watches it and nobody in Nuphos may open it, so no list, badge or Inbox
 * in Nuphos ever shows it.
 */
export async function ensureExternalChat(
  mapping: Pick<
    SlackChannelMapping,
    'slackWorkspaceId' | 'slackChannelId' | 'teamId' | 'externalChatId'
  >,
  userId: string,
  title: string,
): Promise<string> {
  const record = mapping.externalChatId
    ? await agentConversations().findOne(
        { sessionId: mapping.externalChatId, external: 'slack' },
        { projection: { _id: 0, sessionId: 1 } },
      )
    : null

  if (record) return record.sessionId
  const now = new Date()
  const sessionId = randomUUID()

  await agentConversations().insertOne({
    sessionId,
    userId,
    teamId: mapping.teamId,
    kind: 'channel',
    external: 'slack',
    generalAccess: 'none',
    title: await shownText(title),
    firstMessage: '',
    messageCount: 0,
    agentSessionIds: [],
    createdAt: now,
    lastActiveAt: now,
  })
  const kept = await setSlackChannelExternalChat(
    mapping.slackWorkspaceId,
    mapping.slackChannelId,
    sessionId,
    mapping.externalChatId,
  )

  // Another connect got there first: its record is the channel's.
  if (kept !== sessionId) await agentConversations().deleteOne({ sessionId })

  return kept ?? sessionId
}

/**
 * A channel answers with one Bot (#3702), its owner's choice: it comes in while
 * the channel holds no one else's Bot, replacing the owner's own.
 */
export async function bringExternalChatBot(
  externalChatId: string,
  botSessionId: string,
  ownerId: string,
): Promise<boolean> {
  await assertBot(botSessionId)
  const chat = { sessionId: externalChatId, external: { $in: ['slack', 'telegram'] as const } }
  const there = (await agentConversations().findOne(chat))?.agentSessionIds ?? []
  const othersThere = await agentConversations().countDocuments({
    sessionId: { $in: there },
    userId: { $ne: ownerId },
  })

  if (othersThere > 0) return false
  // Only if the channel still holds what was read, so a teammate's Bot is never replaced.
  const { matchedCount } = await agentConversations().updateOne(
    { ...chat, agentSessionIds: there },
    { $set: { agentSessionIds: [botSessionId] } },
  )

  return matchedCount > 0
}

/**
 * Before #4936 a startup backfill made the connecting admin a watcher of each
 * hidden record, so its posts pushed to them and counted as unread.
 */
export async function unwatchExternalChats(): Promise<void> {
  await agentConversations().updateMany(
    { external: 'slack', watcherIds: { $exists: true } },
    { $unset: { watcherIds: '' } },
  )
}

/**
 * A Bot's archive used to take the Slack and Telegram records holding it, and its
 * restore no longer does, so those come back here. One holding a Task stays.
 */
export async function restoreExternalChats(): Promise<void> {
  const archived = {
    external: { $in: ['slack', 'telegram'] as const },
    archivedAt: { $exists: true },
  }
  const held = await agentConversations().distinct('agentSessionIds', archived)
  const bots = await agentConversations().distinct('sessionId', {
    sessionId: { $in: held.flatMap((id) => id ?? []) },
    avatar: { $exists: true },
  })

  await agentConversations().updateMany(
    { ...archived, agentSessionIds: { $in: bots } },
    { $unset: { archivedAt: '' } },
  )
}

/** A disconnected channel's record goes, with the Slack messages it held. */
export async function removeExternalChat(externalChatId: string): Promise<void> {
  await agentMessages().deleteMany({ sessionId: externalChatId })
  await agentConversations().deleteOne({ sessionId: externalChatId, external: 'slack' })
}
