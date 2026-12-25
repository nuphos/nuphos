import { timingSafeEqual } from 'node:crypto'

import { Hono } from 'hono'

import { sealers } from '@/lib/byos/secrets'
import { logError } from '@/lib/observability'
import { handleTelegramUpdate } from '@/lib/telegram/inbound'
import { getTelegramBotById } from '@/lib/telegram/installations'
import { createRouter } from '@/routes/registry/router'

import type { TgUpdate } from '@/lib/telegram/inbound'

// Telegram's webhook: public, so the secret header is the only proof it is Telegram.
const router = createRouter('/telegram', new Hono())

function sameSecret(got: string | undefined, want: string): boolean {
  const a = Buffer.from(got ?? '')
  const b = Buffer.from(want)

  return a.length === b.length && timingSafeEqual(a, b)
}

router.handle('telegram.webhook.create', async (c) => {
  const bot = await getTelegramBotById(c.req.param('botId'))

  // An unknown bot and a wrong secret look alike, so ids cannot be probed.
  if (
    !bot ||
    !sameSecret(
      c.req.header('x-telegram-bot-api-secret-token'),
      sealers.telegram.open(bot.webhookSecret),
    )
  )
    return c.json({ error: 'unauthorized' }, 401)
  const update = (await c.req.json().catch(() => null)) as TgUpdate | null

  if (!update || typeof update.update_id !== 'number') return c.body(null, 200)
  // Telegram redelivers until it gets a 200; a message is stored under its own id, so a
  // redelivered one is not recorded twice.
  try {
    await handleTelegramUpdate(bot, update)
  } catch (err) {
    // Ids only: never the message text. Answer 500 so Telegram redelivers the update.
    logError('telegram.update.error', err, { team_id: bot.teamId, bot_id: bot.botId })

    return c.json({ error: 'retry' }, 500)
  }

  return c.body(null, 200)
})

export const telegramRoutes = router.mount()
