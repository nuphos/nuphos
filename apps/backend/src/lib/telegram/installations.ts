import { sealers } from '@/lib/byos/secrets'

import { createTelegramClient } from './api'
import { telegramBots } from './store'

import type { TelegramBot } from './store'

/** The bot's API client; the token is opened only here, for the call. */
export const clientForBot = (bot: Pick<TelegramBot, 'token'>) =>
  createTelegramClient({ token: sealers.telegram.open(bot.token) })

export const getTelegramBotForTeam = (teamId: string) => telegramBots().findOne({ teamId })

export const getTelegramBotById = (botId: string) => telegramBots().findOne({ botId })

/** What a team member may see of a bot: never the token or the webhook secret. */
export const publicTelegramBot = (bot: TelegramBot) => ({
  botId: bot.botId,
  username: bot.username,
  createdAt: bot.createdAt.toISOString(),
})
