import { randomUUID } from 'node:crypto'

import { agentConversations, agentMessages } from '@/lib/agent/db'
import { shownText } from '@/lib/secrets/shown-text'

import { telegramChats } from './store'

import type { TelegramChat } from './store'

/**
 * A connected Telegram chat's hidden record, as a connected Slack channel has
 * (#3702): what its Bots read and post there. Made on first connect, kept while
 * the chat stays connected, deleted with its messages on disconnect.
 */
export async function ensureTelegramExternalChat(
  chat: Pick<TelegramChat, '_id' | 'teamId' | 'title' | 'externalChatId'>,
  userId: string,
): Promise<string> {
  const record = chat.externalChatId
    ? await agentConversations().findOne(
        { sessionId: chat.externalChatId, external: 'telegram' },
        { projection: { _id: 0, sessionId: 1 } },
      )
    : null

  if (record) return record.sessionId
  const now = new Date()
  const sessionId = randomUUID()

  await agentConversations().insertOne({
    sessionId,
    userId,
    teamId: chat.teamId,
    kind: 'channel',
    external: 'telegram',
    generalAccess: 'none',
    title: await shownText(chat.title),
    firstMessage: '',
    messageCount: 0,
    agentSessionIds: [],
    createdAt: now,
    lastActiveAt: now,
  })
  // Only if no other connect got there first: its record is the chat's.
  const claimed = await telegramChats().findOneAndUpdate(
    { _id: chat._id, externalChatId: chat.externalChatId },
    { $set: { externalChatId: sessionId, connectedBy: userId } },
    { returnDocument: 'after' },
  )

  if (claimed) return sessionId
  await agentConversations().deleteOne({ sessionId })

  return (await telegramChats().findOne({ _id: chat._id }))?.externalChatId ?? sessionId
}

/** A disconnected chat's record goes, with the Telegram messages it held. */
export async function removeTelegramExternalChat(externalChatId: string): Promise<void> {
  await agentMessages().deleteMany({ sessionId: externalChatId })
  await agentConversations().deleteOne({ sessionId: externalChatId, external: 'telegram' })
}
