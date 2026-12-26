import { channelUploadPart } from '@/lib/agent/channel-attachments'
import { postChannelMessage } from '@/lib/agent/channel-chat'
import { replyQuote } from '@/lib/agent/channel-reply'
import { getConversationBySessionId } from '@/lib/agent/db'
import { isChannel } from '@/lib/agent/db/channels'
import { ingestInboundFiles } from '@/lib/agent/inbound-files'
import { logError, logEvent } from '@/lib/observability'

import { telegramPostId } from './external-chat-post'
import { clientForBot } from './installations'
import { telegramChats } from './store'

import type { TelegramBot, TelegramChat } from './store'

type TgUser = {
  id: number
  is_bot?: boolean
  first_name?: string
  last_name?: string
  username?: string
}
type TgEntity = { type: string; offset: number; length: number }
type TgChat = { id: number; type: TelegramChat['chatType']; title?: string }
export type TgMessage = {
  message_id: number
  message_thread_id?: number
  is_topic_message?: boolean
  from?: TgUser
  chat: TgChat
  text?: string
  caption?: string
  entities?: TgEntity[]
  caption_entities?: TgEntity[]
  photo?: { file_id: string; file_size?: number; width?: number; height?: number }[]
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number }
  reply_to_message?: { message_id: number; from?: TgUser }
}
export type TgUpdate = {
  update_id: number
  message?: TgMessage
  my_chat_member?: { chat: TgChat; new_chat_member?: { status?: string; user?: TgUser } }
}

const GROUPS = new Set<TelegramChat['chatType']>(['group', 'supergroup'])

/** The forum topic a message belongs to, or 0 for the chat as a whole. */
const topicOf = (m: TgMessage) => (m.is_topic_message ? (m.message_thread_id ?? 0) : 0)

/**
 * Whether a message is for the bot. Only a group counts: an @mention of exactly this
 * bot, a reply to the bot's own message, or a /command not aimed at another bot. A forum
 * topic's messages all "reply" to the topic's first message, which is not a reply to anyone.
 */
export function isAddressed(m: TgMessage, bot: Pick<TelegramBot, 'botId' | 'username'>): boolean {
  if (!GROUPS.has(m.chat.type)) return false
  const text = m.text ?? m.caption ?? ''
  const entities = m.text === undefined ? m.caption_entities : m.entities
  const handle = `@${bot.username}`.toLowerCase()
  const reply = m.reply_to_message
  const isTopicRoot = reply?.message_id === m.message_thread_id
  const word = (e: TgEntity) => text.slice(e.offset, e.offset + e.length).toLowerCase()
  const mentioned = entities?.some((e) => e.type === 'mention' && word(e) === handle)
  // `/status` or `/status@this_bot`; `/status@other_bot` is for someone else.
  const commanded = entities?.some((e) => {
    if (e.type !== 'bot_command' || e.offset !== 0) return false
    const target = word(e).split('@')[1]

    return target === undefined || `@${target}` === handle
  })

  return (
    Boolean(mentioned) ||
    Boolean(commanded) ||
    (!isTopicRoot && String(reply?.from?.id) === bot.botId)
  )
}

type Attachment = { fileId: string; fileName: string; contentType: string }

/** The one file a message carries: its largest photo, or its document. */
export function attachmentOf(m: TgMessage): Attachment | undefined {
  if (m.document)
    return {
      fileId: m.document.file_id,
      fileName: m.document.file_name || `document-${String(m.message_id)}`,
      contentType: m.document.mime_type || 'application/octet-stream',
    }
  const photo = m.photo?.toSorted((a, b) => (a.file_size ?? 0) - (b.file_size ?? 0)).at(-1)

  return photo
    ? {
        fileId: photo.file_id,
        fileName: `photo-${String(m.message_id)}.jpg`,
        contentType: 'image/jpeg',
      }
    : undefined
}

const UNREAD_NOTE = '[A file attached to this message could not be read.]'

/**
 * Stores what a person sent into the chat's file store, as a part of their message.
 * Never throws: a file Telegram will not hand over must not lose the words with it.
 */
async function receiveFile(
  bot: TelegramBot,
  record: { teamId?: string; userId: string; sessionId: string },
  file: Attachment,
): Promise<object | undefined> {
  try {
    const client = clientForBot(bot)
    const located = await client.getFile(file.fileId)
    const bytes = located && (await client.downloadFile(located.path))
    const { teamId } = record
    const ingested =
      bytes && teamId
        ? await ingestInboundFiles({
            teamId,
            userId: record.userId,
            sessionId: record.sessionId,
            files: [{ fileName: file.fileName, contentType: file.contentType, bytes }],
            label: 'Telegram attachment',
          })
        : null

    return ingested && teamId
      ? await channelUploadPart(teamId, record.userId, ingested.groupId)
      : undefined
  } catch (error) {
    logError('telegram.inbound_file.failed', error, { team_id: bot.teamId })

    return undefined
  }
}

const senderName = (u: TgUser) =>
  [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id)

/** Records that the bot is in a group, so an admin can connect it. Connects nothing. */
async function discoverChat(bot: TelegramBot, chat: TgChat, threadId: number): Promise<void> {
  if (!GROUPS.has(chat.type)) return
  await telegramChats().updateOne(
    { botId: bot.botId, chatId: String(chat.id), threadId },
    {
      $set: { title: chat.title ?? String(chat.id), chatType: chat.type },
      $setOnInsert: { teamId: bot.teamId, createdAt: new Date() },
    },
    { upsert: true },
  )
}

/** A connected topic's own mapping wins; otherwise the whole chat's. */
export async function pickMapping(
  topic: TelegramChat | null,
  threadId: number,
  wholeChat: () => Promise<TelegramChat | null>,
): Promise<TelegramChat | null> {
  return topic?.externalChatId || !threadId ? topic : await wholeChat()
}

/** One update from Telegram. Never throws for an update it cannot use. */
export async function handleTelegramUpdate(bot: TelegramBot, update: TgUpdate): Promise<void> {
  const member = update.my_chat_member

  if (member) {
    const status = member.new_chat_member?.status

    if (status === 'member' || status === 'administrator') await discoverChat(bot, member.chat, 0)
    else if (status === 'left' || status === 'kicked') {
      // Out of the chat: an unconnected row is noise. A connected one stays, and
      // a Bot's post there is refused by Telegram, so the Bot learns of it.
      await telegramChats().deleteMany({
        botId: bot.botId,
        chatId: String(member.chat.id),
        externalChatId: { $exists: false },
      })
    }

    return
  }
  const message = update.message
  const text = (message?.text ?? message?.caption ?? '').trim()

  const attachment = message && attachmentOf(message)

  if (!message?.from || message.from.is_bot || (!text && !attachment)) return
  if (!isAddressed(message, bot)) return
  const chatId = String(message.chat.id)
  const threadId = topicOf(message)

  await discoverChat(bot, message.chat, threadId)
  const mapped = await pickMapping(
    await telegramChats().findOne({ botId: bot.botId, chatId, threadId }),
    threadId,
    () => telegramChats().findOne({ botId: bot.botId, chatId, threadId: 0 }),
  )

  if (!mapped?.externalChatId) return
  const record = await getConversationBySessionId(mapped.externalChatId)

  if (
    !record ||
    !isChannel(record) ||
    record.external !== 'telegram' ||
    record.teamId !== bot.teamId
  ) {
    logEvent('warn', 'telegram.external_chat.unavailable', { team_id: bot.teamId })

    return
  }
  const reply = message.reply_to_message
  const replyTo =
    reply && reply.message_id !== message.message_thread_id
      ? await replyQuote(record, telegramPostId(chatId, reply.message_id))
      : undefined

  const stored = attachment ? await receiveFile(bot, record, attachment) : undefined

  await postChannelMessage(record, {
    id: telegramPostId(chatId, message.message_id),
    text: attachment && !stored ? [text, UNREAD_NOTE].filter(Boolean).join('\n\n') : text,
    ...(stored ? { files: [stored] } : {}),
    // Anyone in the group can write: never a teammate, so never the owner, and fenced as data.
    metadata: {
      version: 1,
      sender: {
        type: 'user',
        id: `telegram:${bot.botId}:${String(message.from.id)}`,
        displayName: senderName(message.from),
      },
      source: 'telegram',
      ...(threadId ? { telegramThreadId: threadId } : {}),
      sentAt: new Date().toISOString(),
      unattested: true,
      ...(replyTo ? { replyTo } : {}),
    },
  })
}
