import { db } from '@/lib/db'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { Collection, ObjectId } from 'mongodb'

/** A team's Telegram bot: one per team, bound by an admin with a BotFather token. */
export type TelegramBot = {
  _id: ObjectId
  teamId: string
  /** Telegram's id for the bot; the public webhook path is built from it. */
  botId: string
  username: string
  token: EncryptedSecret
  /** Proves a webhook call is Telegram's; sent back in X-Telegram-Bot-Api-Secret-Token. */
  webhookSecret: EncryptedSecret
  createdBy: string
  createdAt: Date
}

/**
 * A Telegram group (or one forum topic of it) the bot was added to. It stays
 * unconnected until a team admin maps it to an external chat record, so a stranger
 * adding the bot to a group reaches nothing.
 */
export type TelegramChat = {
  _id: ObjectId
  teamId: string
  botId: string
  chatId: string
  /** The forum topic, or 0 for the whole chat. */
  threadId: number
  title: string
  chatType: 'private' | 'group' | 'supergroup' | 'channel'
  /** Set once an admin connects it: the hidden record the Bots read and post in. */
  externalChatId?: string
  connectedBy?: string
  createdAt: Date
}

export const telegramBots = (): Collection<TelegramBot> =>
  db().collection<TelegramBot>('telegram_bots')

export const telegramChats = (): Collection<TelegramChat> =>
  db().collection<TelegramChat>('telegram_chats')

export const partialDeliveries = () =>
  db().collection<{ _id: string; ids: number[]; expiresAt: Date }>('telegram_partial_deliveries')

export async function setupTelegramIndexes(): Promise<void> {
  await partialDeliveries().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
  await telegramBots().createIndex({ teamId: 1 }, { unique: true, background: true })
  await telegramBots().createIndex({ botId: 1 }, { unique: true, background: true })
  await telegramChats().createIndex(
    { botId: 1, chatId: 1, threadId: 1 },
    { unique: true, background: true },
  )
  await telegramChats().createIndex({ externalChatId: 1 }, { sparse: true, background: true })
}
