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
  record: Pick<AgentConversation, 'sessionId'>,
  text: string,
  files: object[],
  replyTo: MessageMetadata['replyTo'],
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
  const ids = await clientForBot(bot).sendText({
    chatId: chat.chatId,
    text,
    ...(chat.threadId ? { threadId: chat.threadId } : {}),
    ...(replyToMessageId && Number.isSafeInteger(replyToMessageId) ? { replyToMessageId } : {}),
  })

  if (ids.length === 0) throw new AppError(502, 'telegram_api_error', 'Telegram sent nothing')

  return telegramPostId(chat.chatId, ids[0]!)
}
