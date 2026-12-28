import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { sendDiscordApproval, sendDiscordMessage } from '@/lib/discord/api'
import { patchLarkCard, replyLarkMessage, sendLarkMessage } from '@/lib/lark/api'
import { createTelegramClient } from '@/lib/telegram/api'
import { createWhatsAppClient } from '@/lib/whatsapp/api'

const KEY = `ghp_${'A1b2C3d4E'.repeat(4)}`
const MARK = '[REDACTED:github-token]'
const TEXT = `token ${KEY} end`
const ctx = { appId: 'cli_test', appSecret: 'not-real', domain: 'larksuite' as const }

let sent: string[] = []
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>
const botToken = config.discord.botToken

beforeEach(() => {
  sent = []
  config.discord.botToken = 'not-real'
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
    _url: unknown,
    init?: RequestInit,
  ) => {
    if (typeof init?.body === 'string') sent.push(init.body)

    return Response.json({
      ok: true,
      code: 0,
      tenant_access_token: 'not-real',
      expire: 7200,
      result: { message_id: 1 },
      data: { message_id: 'om_1' },
    })
  }) as unknown as typeof fetch)
})

afterEach(() => {
  fetchSpy.mockRestore()
  config.discord.botToken = botToken
})

const card = { elements: [{ tag: 'markdown', content: TEXT }] }
const senders: [string, () => Promise<unknown>][] = [
  ['Discord message', () => sendDiscordMessage('1', TEXT)],
  [
    'Discord approval',
    () => sendDiscordApproval({ channelId: '1', content: TEXT, decisionId: 'd' }),
  ],
  [
    'Lark message',
    () =>
      sendLarkMessage({
        ctx,
        receiveIdType: 'chat_id',
        receiveId: 'oc_1',
        msgType: 'text',
        content: JSON.stringify({ text: TEXT }),
      }),
  ],
  [
    'Lark reply',
    () =>
      replyLarkMessage({
        ctx,
        messageId: 'om_1',
        msgType: 'interactive',
        content: JSON.stringify(card),
      }),
  ],
  [
    'Lark card update',
    () => patchLarkCard({ ctx, messageId: 'om_1', content: JSON.stringify(card) }),
  ],
  [
    'Telegram',
    () => createTelegramClient({ token: '1:not-real' }).sendText({ chatId: '1', text: TEXT }),
  ],
  ['WhatsApp', () => createWhatsAppClient({ token: 'not-real' }).sendText('1', TEXT)],
]

describe('chat channel messages', () => {
  test.each(senders)('%s carries the shown text', async (_name, send) => {
    await send()
    const wire = sent.join('\n')

    expect(wire).toContain(MARK)
    expect(wire).not.toContain(KEY)
  })
})
