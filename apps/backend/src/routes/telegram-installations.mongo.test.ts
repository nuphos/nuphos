import { randomInt, randomUUID } from 'node:crypto'

import { describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import * as backendUrl from '@/lib/claude-code-preview/runtime-backend-url'
import { closeDb, connectDb } from '@/lib/db'
import { AppError } from '@/lib/errors'
import * as telegram from '@/lib/telegram/api'
import { telegramBots } from '@/lib/telegram/store'

import { telegramRoutes } from './telegram'
import { telegramInstallationsRoutes } from './telegram-installations'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

describe.skipIf(!process.env.TEST_MONGODB_URI)('Telegram registration', () => {
  test('a lost setWebhook response does not break delivery after reconnect', async () => {
    await connectDb()
    const teamId = randomUUID()
    const botId = randomInt(100000, 999999999)
    const app = new Hono<{ Variables: TeamAuthVariables }>()

    app.use('*', async (c, next) => {
      c.set('userId', teamId)
      c.set('teamId', teamId as VerifiedTeamId)
      c.set('teamRole', 'ADMINISTRATOR')
      await next()
    })
    app.onError((err, c) => c.json({}, err instanceof AppError ? err.status : 500))
    app.route('/install', telegramInstallationsRoutes)
    app.route('/telegram', telegramRoutes)
    const bind = () =>
      app.request('/install', {
        method: 'PUT',
        body: JSON.stringify({ token: `${String(botId)}:${'a'.repeat(35)}` }),
      })
    const oldKey = process.env.LINODE_BYOK_ENCRYPTION_KEY

    process.env.LINODE_BYOK_ENCRYPTION_KEY = 'ab'.repeat(32)
    const url = spyOn(backendUrl, 'requirePublicBackendUrl').mockReturnValue('https://example.test')
    let registered = ''
    const client = spyOn(telegram, 'createTelegramClient').mockReturnValue({
      ...telegram.createTelegramClient({ token: 'fixture' }),
      getMe: () => Promise.resolve({ id: botId, username: 'fixture_bot', name: 'Fixture' }),
      setWebhook: (_url, secret) => {
        const reconnect = Boolean(registered)

        registered = secret

        return reconnect ? Promise.reject(new Error('response lost')) : Promise.resolve()
      },
    })

    try {
      expect((await bind()).status).toBe(200)
      expect((await bind()).status).toBe(502)
      const webhook = await app.request(`/telegram/webhook/${String(botId)}`, {
        method: 'POST',
        headers: { 'x-telegram-bot-api-secret-token': registered },
        body: '{}',
      })

      expect(webhook.status).toBe(200)
    } finally {
      client.mockRestore()
      url.mockRestore()
      if (oldKey === undefined) delete process.env.LINODE_BYOK_ENCRYPTION_KEY
      else process.env.LINODE_BYOK_ENCRYPTION_KEY = oldKey
      await telegramBots().deleteOne({ teamId })
      await closeDb()
    }
  })
})
