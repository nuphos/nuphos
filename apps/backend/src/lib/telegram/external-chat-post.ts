import { createHash } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { agentMessages } from '@/lib/agent/db'
import { readBoundedBody } from '@/lib/agent/inbound-files'
import { parseMessageMetadata } from '@/lib/agent/message-metadata'
import { AppError } from '@/lib/errors'
import { resolveDownloads } from '@/lib/file-transfer/service'

import { MAX_DOCUMENT_BYTES, MAX_TEXT } from './api'
import { clientForBot } from './installations'
import { withRegistration } from './registration'
import { partialDeliveries, telegramBots, telegramChats } from './store'

import type { DeliveryProgress } from './api'
import type { AgentConversation } from '@/lib/agent/db'
import type { MessageMetadata } from '@/lib/agent/message-metadata'

/** A Telegram message's id in the record: unique per chat, so a redelivery is the same post. */
export const telegramPostId = (chatId: string, messageId: number | string) =>
  `tg:${chatId}:${String(messageId)}`

/**
 * A Bot's post in a Telegram chat's external chat is a message in that chat: its
 * people are in Telegram. A forum topic is kept, and an answer to a message
 * replies to it. Throws when Telegram refuses it, so the Bot learns its words
 * were not fully delivered. Returns the post's id for the record.
 */
export async function postToTelegram(
  record: Pick<AgentConversation, 'sessionId' | 'userId'> & { senderId: string },
  text: string,
  files: object[],
  replyTo: MessageMetadata['replyTo'],
  readThrough?: number,
): Promise<{ id: string; telegramThreadId?: number }> {
  const chat = await telegramChats().findOne({ externalChatId: record.sessionId })
  const bot = chat && (await telegramBots().findOne({ botId: chat.botId }))

  if (!chat || !bot)
    throw new AppError(409, 'telegram_chat_unavailable', 'This chat is no longer in Telegram.')
  const prefix = telegramPostId(chat.chatId, '')
  const replyToMessageId = replyTo?.id?.startsWith(prefix)
    ? Number(replyTo.id.slice(prefix.length))
    : undefined
  const threadId = chat.threadId || (await postTopic(record, replyTo?.id, readThrough))
  const client = clientForBot(bot)
  const args = {
    chatId: chat.chatId,
    text,
    ...(threadId ? { threadId } : {}),
    ...(replyToMessageId && Number.isSafeInteger(replyToMessageId) ? { replyToMessageId } : {}),
  }
  // Read every file before sending anything, so a file that cannot be read sends nothing.
  const attachments = await loadFiles(chat.teamId, record.userId, files)
  // Retry the same post, not a similar answer to a different message or from another Bot.
  const ids = !text
    ? []
    : text.length <= MAX_TEXT
      ? await client.sendText(args)
      : await resumeDelivery(
          [
            bot.botId,
            record.sessionId,
            record.senderId,
            threadId,
            replyToMessageId,
            readThrough,
            text,
          ],
          (progress) => client.sendText(args, progress),
        )

  // The answer's reply applies to its first message only.
  for (const [i, file] of attachments.entries())
    ids.push(
      await client.sendFile({
        ...file,
        chatId: chat.chatId,
        ...(threadId ? { threadId } : {}),
        ...(replyToMessageId && ids.length === 0 && i === 0 ? { replyToMessageId } : {}),
      }),
    )
  const [first] = ids

  if (first === undefined) throw new AppError(502, 'telegram_api_error', 'Telegram sent nothing')

  return {
    id: telegramPostId(chat.chatId, first),
    ...(threadId ? { telegramThreadId: threadId } : {}),
  }
}

type Attachment = { fileName: string; contentType: string | null; bytes: Uint8Array }

/** The bytes of the finished file groups a Bot posts, read from the store as the chat's own. */
async function loadFiles(teamId: string, userId: string, parts: object[]): Promise<Attachment[]> {
  const groupIds = parts.flatMap((part) => {
    const { type, groupId } = part as { type?: unknown; groupId?: unknown }

    return type === 'transfer-download' && typeof groupId === 'string' ? [groupId] : []
  })
  const scope = { teamId: new ObjectId(teamId), userId }
  const groups = await Promise.all(groupIds.map((id) => resolveDownloads(scope, id)))
  const out: Attachment[] = []

  // One at a time: whole files are held in memory on their way to Telegram.
  for (const file of groups.flatMap((group) => group.files)) {
    const response = file.downloadUrl
      ? await fetch(file.downloadUrl, { signal: AbortSignal.timeout(120_000) }).catch(() => null)
      : null
    const bytes = response?.ok ? await readBoundedBody(response, MAX_DOCUMENT_BYTES) : null

    if (!bytes)
      throw new AppError(
        502,
        'telegram_file_unreadable',
        `${file.fileName} could not be read, or is too large for Telegram.`,
      )
    out.push({ fileName: file.fileName, contentType: file.contentType ?? null, bytes })
  }

  return out
}

// Keep only confirmed message IDs, never the text. Once the final part lands,
// the caller records one channel post under the original first message ID.
async function resumeDelivery(
  identity: unknown[],
  send: (progress: DeliveryProgress) => Promise<number[]>,
) {
  const _id = createHash('sha256').update(JSON.stringify(identity)).digest('hex')

  return withRegistration(`delivery:${_id}`, async () => {
    const pending = partialDeliveries()
    const previous = await pending.findOne({ _id, expiresAt: { $gt: new Date() } })
    const ids = await send({
      sent: previous?.ids ?? [],
      save: async (confirmed) => {
        await pending.updateOne(
          { _id },
          { $set: { ids: confirmed, expiresAt: new Date(Date.now() + 3_600_000) } },
          { upsert: true },
        )
      },
    })

    await pending.deleteOne({ _id })

    return ids
  })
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
  // Later arrivals must not influence this answer. The last message read
  // cannot stand for every topic in the batch either.
  const recent = agentMessages()
    .find(
      { ...filter, ...(readThrough !== undefined ? { index: { $lte: readThrough } } : {}) },
      { projection: { metadata: 1 } },
    )
    .sort({ index: -1 })
  const topics = new Set<number>()

  try {
    for await (const post of recent) {
      const metadata = parseMessageMetadata(post.metadata)

      if (metadata?.source !== 'telegram') break
      topics.add(metadata.telegramThreadId ?? 0)
      if (topics.size > 1)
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
