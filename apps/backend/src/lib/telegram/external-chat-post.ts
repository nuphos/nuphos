import { agentMessages } from '@/lib/agent/db'
import { parseMessageMetadata } from '@/lib/agent/message-metadata'
import { AppError } from '@/lib/errors'

import { clientForBot } from './installations'
import { telegramBots, telegramChats } from './store'

import type { AgentConversation } from '@/lib/agent/db'
import type { MessageMetadata } from '@/lib/agent/message-metadata'

/** A Telegram message's id in the record: unique per chat, so a redelivery is the same post. */
export const telegramPostId = (chatId: string, messageId: number | string) =>
  `tg:${chatId}:${String(messageId)}`

/**
 * A Bot's post in a Telegram chat's external chat is a message in that chat: its
 * people are in Telegram. A forum topic is kept, and an answer to a message
 * replies to it. Throws when Telegram refuses it, so the Bot learns its words
 * reached no one. Returns the post's id for the record.
 */
export async function postToTelegram(
  record: Pick<AgentConversation, 'sessionId' | 'userId'>,
  text: string,
  files: object[],
  replyTo: MessageMetadata['replyTo'],
  readThrough?: number,
): Promise<string> {
  if (files.length > 0) throw new Error('Files cannot be posted to a Telegram chat yet.')
  const chat = await telegramChats().findOne({ externalChatId: record.sessionId })
  const bot = chat && (await telegramBots().findOne({ botId: chat.botId }))

  if (!chat || !bot)
    throw new AppError(409, 'telegram_chat_unavailable', 'This chat is no longer in Telegram.')
  const prefix = telegramPostId(chat.chatId, '')
  const replyToMessageId = replyTo?.id?.startsWith(prefix)
    ? Number(replyTo.id.slice(prefix.length))
    : undefined
  const threadId = chat.threadId || (await postTopic(record, replyTo?.id, readThrough))
  const ids = await clientForBot(bot).sendText({
    chatId: chat.chatId,
    text,
    ...(threadId ? { threadId } : {}),
    ...(replyToMessageId && Number.isSafeInteger(replyToMessageId) ? { replyToMessageId } : {}),
  })

  if (ids.length === 0) throw new AppError(502, 'telegram_api_error', 'Telegram sent nothing')

  return telegramPostId(chat.chatId, ids[0]!)
}

// Never guess between concurrent topics. An explicit quote selects its own message;
// otherwise use the outstanding batch of inbound messages since the last answer.
async function postTopic(
  record: Pick<AgentConversation, 'sessionId' | 'userId'>,
  messageId?: string,
  readThrough?: number,
) {
  const filter = { sessionId: record.sessionId, userId: record.userId }

  if (messageId) {
    const post = await agentMessages().findOne(
      { ...filter, messageId },
      { projection: { metadata: 1 } },
    )

    return parseMessageMetadata(post?.metadata)?.telegramThreadId
  }
  // A newer topic may arrive while the Bot is composing its answer.
  if (readThrough !== undefined) {
    const lastRead = await agentMessages().findOne(
      { ...filter, index: readThrough },
      { projection: { metadata: 1 } },
    )

    return parseMessageMetadata(lastRead?.metadata)?.telegramThreadId
  }
  const recent = agentMessages()
    .find(filter, { projection: { metadata: 1 } })
    .sort({ index: -1 })
    .limit(51)
  const topics = new Set<number>()
  let count = 0

  try {
    for await (const post of recent) {
      const metadata = parseMessageMetadata(post.metadata)

      if (metadata?.source !== 'telegram') break
      topics.add(metadata.telegramThreadId ?? 0)
      if (topics.size > 1 || ++count > 50)
        throw new AppError(
          409,
          'telegram_topic_required',
          'Specify replyTo to select the Telegram topic.',
        )
    }
  } finally {
    await recent.close()
  }

  return topics.values().next().value
}
