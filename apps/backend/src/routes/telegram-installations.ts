import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'

import { ownsChannelAgent } from '@/lib/agent/db/channels'
import { sealers } from '@/lib/byos/secrets'
import { requirePublicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { bringExternalChatBot } from '@/lib/slack/external-chats'
import { withBridgesAllowed } from '@/lib/team-encryption'
import { createTelegramClient, TelegramError } from '@/lib/telegram/api'
import {
  ensureTelegramExternalChat,
  removeTelegramExternalChat,
} from '@/lib/telegram/external-chats'
import {
  clientForBot,
  getTelegramBotForTeam,
  publicTelegramBot,
} from '@/lib/telegram/installations'
import { withRegistration } from '@/lib/telegram/registration'
import { telegramBots, telegramChats } from '@/lib/telegram/store'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { TelegramChat } from '@/lib/telegram/store'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { MiddlewareHandler } from 'hono'

// A team binds one Telegram bot, made with @BotFather, and connects its group chats.
const router = createRouter('/teams/:teamId/telegram', new Hono<{ Variables: TeamAuthVariables }>())

// A bot token looks like 123456789:AA… (numeric id, colon, 35 URL-safe characters).
const TOKEN_RE = /^\d{5,}:[\w-]{30,}$/

const webhookUrlFor = (botId: string) => `${requirePublicBackendUrl()}/telegram/webhook/${botId}`

const chatView = (chat: TelegramChat) => ({
  id: chat._id.toHexString(),
  chatId: chat.chatId,
  threadId: chat.threadId,
  title: chat.title,
  chatType: chat.chatType,
  connected: Boolean(chat.externalChatId),
  externalChatId: chat.externalChatId ?? null,
})

function chatIdParam(raw: string): TelegramChat['_id'] {
  return parseObjectId(raw, 'chatId')
}

router.handle('teams.telegram.list', async (c) => {
  const teamId = c.get('teamId')
  const bot = await getTelegramBotForTeam(teamId)

  if (!bot) return c.json({ bot: null, chats: [] })
  const chats = await telegramChats().find({ botId: bot.botId }).sort({ title: 1 }).toArray()

  return c.json({ bot: publicTelegramBot(bot), chats: chats.map(chatView) })
})

const serializeRegistration: MiddlewareHandler<{ Variables: TeamAuthVariables }> = (c, next) =>
  withRegistration(`team:${c.get('teamId')}`, next)

// Bind (or replace) the team's bot with a BotFather token. Telegram proves the
// token by answering getMe; the webhook secret is made here and never shown.
router.handle(
  'teams.telegram.put',
  requireTeamRole('ADMINISTRATOR'),
  serializeRegistration,
  async (c) => {
    const teamId = c.get('teamId')
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const token = typeof body.token === 'string' ? body.token.trim() : ''

    if (!TOKEN_RE.test(token)) throw new AppError(400, 'invalid_request', 'A bot token is required')
    const client = createTelegramClient({ token })
    let me: Awaited<ReturnType<typeof client.getMe>>

    try {
      me = await client.getMe()
    } catch (err) {
      if (err instanceof TelegramError && err.failure === 'invalid_token')
        throw new AppError(400, 'invalid_telegram_token', 'Telegram rejected this bot token')
      throw new AppError(502, 'telegram_unavailable', 'Telegram did not answer; try again')
    }
    const botId = String(me.id)
    const existing = await getTelegramBotForTeam(teamId)
    // Keep the old bot reserved until its webhook has been removed, even after its row changes.
    const register = async () => {
      const taken = await telegramBots().findOne({ botId, teamId: { $ne: teamId } })

      if (taken)
        throw new AppError(
          409,
          'telegram_bot_taken',
          'This bot is already connected to another team',
        )
      // Telegram may apply setWebhook even if its response never arrives.
      // Keep both sides in sync when a reconnect rolls back locally.
      const secret =
        existing?.botId === botId
          ? sealers.telegram.open(existing.webhookSecret)
          : randomBytes(32).toString('base64url')

      // Written before the webhook is set: a team that lost a race for this bot fails on the
      // unique index without having touched the winner's webhook.
      await withBridgesAllowed(teamId, () =>
        telegramBots().updateOne(
          { teamId },
          {
            $set: {
              botId,
              username: me.username,
              token: sealers.telegram.seal(token),
              webhookSecret: sealers.telegram.seal(secret),
              createdBy: c.get('userId'),
            },
            $setOnInsert: { createdAt: new Date() },
          },
          { upsert: true },
        ),
      )
      try {
        await client.setWebhook(webhookUrlFor(botId), secret)
      } catch {
        if (existing) await telegramBots().replaceOne({ teamId }, existing)
        else await telegramBots().deleteOne({ teamId })
        throw new AppError(502, 'telegram_webhook_failed', 'Telegram did not accept the webhook')
      }
      // A different bot starts clean: the old one's chats are not this bot's, and its
      // webhook must stop pointing at us.
      if (existing && existing.botId !== botId) {
        await clientForBot(existing)
          .deleteWebhook()
          .catch(() => {})
        await dropTelegramChats(existing.botId)
      }
      const bot = await getTelegramBotForTeam(teamId)

      return c.json({ bot: publicTelegramBot(bot!) })
    }

    return withRegistration(`bot:${botId}`, () =>
      existing && existing.botId !== botId
        ? withRegistration(`bot:${existing.botId}`, register)
        : register(),
    )
  },
)

router.handle(
  'teams.telegram.delete',
  requireTeamRole('ADMINISTRATOR'),
  serializeRegistration,
  async (c) => {
    const bot = await getTelegramBotForTeam(c.get('teamId'))

    if (bot) {
      await clientForBot(bot)
        .deleteWebhook()
        .catch(() => {})
      await dropTelegramChats(bot.botId)
      await telegramBots().deleteOne({ _id: bot._id })
    }

    return c.body(null, 204)
  },
)

async function dropTelegramChats(botId: string): Promise<void> {
  for (const chat of await telegramChats().find({ botId }).toArray())
    if (chat.externalChatId) await removeTelegramExternalChat(chat.externalChatId)
  await telegramChats().deleteMany({ botId })
}

// Connect a chat the bot was added to: its Bots then read and post there. A forum
// topic is connected on its own with `threadId`; without it the whole chat is.
router.handle(
  'teams.telegram.chats.put',
  requireTeamRole('ADMINISTRATOR'),
  serializeRegistration,
  async (c) => {
    const teamId = c.get('teamId')
    const bot = await getTelegramBotForTeam(teamId)
    const chat =
      bot &&
      (await telegramChats().findOne({ _id: chatIdParam(c.req.param('chatId')), botId: bot.botId }))

    if (!chat) throw new AppError(404, 'not_found', 'Add the bot to the chat first')
    const externalChatId = await ensureTelegramExternalChat(chat, c.get('userId'))

    return c.json({ chat: chatView({ ...chat, externalChatId }) })
  },
)

router.handle(
  'teams.telegram.chats.delete',
  requireTeamRole('ADMINISTRATOR'),
  serializeRegistration,
  async (c) => {
    const bot = await getTelegramBotForTeam(c.get('teamId'))
    const chat =
      bot &&
      (await telegramChats().findOne({ _id: chatIdParam(c.req.param('chatId')), botId: bot.botId }))

    if (chat?.externalChatId) {
      await removeTelegramExternalChat(chat.externalChatId)
      await telegramChats().updateOne(
        { _id: chat._id },
        { $unset: { externalChatId: '', connectedBy: '' } },
      )
    }

    return c.body(null, 204)
  },
)

// A connected chat answers with one Bot, its owner's choice (as a Slack channel does).
router.handle('teams.telegram.chats.bots.create', serializeRegistration, async (c) => {
  const teamId = c.get('teamId')
  const userId = c.get('userId')
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const botSessionId = typeof body.botSessionId === 'string' ? body.botSessionId : ''
  const bot = await getTelegramBotForTeam(teamId)
  const chat =
    bot &&
    (await telegramChats().findOne({ _id: chatIdParam(c.req.param('chatId')), botId: bot.botId }))

  if (!chat?.externalChatId) throw new AppError(404, 'not_found', 'This chat is not connected')
  if (!(await ownsChannelAgent(botSessionId, userId, teamId)))
    throw new AppError(403, 'forbidden', 'Only a Bot’s owner can bring it into a Telegram chat')
  if (!(await bringExternalChatBot(chat.externalChatId, botSessionId, userId)))
    throw new AppError(
      409,
      'telegram_chat_has_bot',
      'This chat already has a teammate’s Bot; only its owner can change it',
    )

  return c.json({ chat: chatView(chat) })
})

export const telegramInstallationsRoutes = router.mount()
