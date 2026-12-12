import { afterEach, describe, expect, test } from 'bun:test'

import { createTelegramClient, splitText, TelegramError } from './api'

const TOKEN = '123456:test-token-not-real-aaaaaaaaaaaaaaaaaaa'

type Seen = { path: string; body: unknown }
let server: ReturnType<typeof Bun.serve> | null = null
let seen: Seen[] = []

// A fake Bot API: each request is answered by the next scripted response.
function serve(replies: Response[]) {
  seen = []
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, body: await req.json().catch(() => null) })

      return replies.shift() ?? new Response('{}', { status: 500 })
    },
  })

  return createTelegramClient({ token: TOKEN, baseUrl: `http://localhost:${server.port}` })
}

afterEach(() => {
  void server?.stop(true)
  server = null
})

const ok = (result: unknown) => Response.json({ ok: true, result })
const fail = (status: number, description: string) =>
  Response.json({ ok: false, error_code: status, description }, { status })

describe('getMe', () => {
  test('puts the token in the path and reads the bot', async () => {
    const client = serve([ok({ id: 42, username: 'nuphos_bot', first_name: 'Nuphos' })])

    expect(await client.getMe()).toEqual({ id: 42, username: 'nuphos_bot', name: 'Nuphos' })
    expect(seen[0]?.path).toBe(`/bot${TOKEN}/getMe`)
  })

  test('a rejected token is invalid_token and the error never carries it', async () => {
    const client = serve([fail(401, 'Unauthorized')])
    const err = await client.getMe().catch((e: unknown) => e)

    expect(err).toBeInstanceOf(TelegramError)
    expect((err as TelegramError).failure).toBe('invalid_token')
    expect((err as Error).message).not.toContain(TOKEN)
  })

  test('a network failure is unavailable without the URL in the error', async () => {
    const client = createTelegramClient({ token: TOKEN, baseUrl: 'http://127.0.0.1:1' })
    const err = (await client.getMe().catch((e: unknown) => e)) as TelegramError

    expect(err.failure).toBe('unavailable')
    expect(err.message).not.toContain(TOKEN)
    expect(err.cause).toBeUndefined()
  })
})

describe('setWebhook', () => {
  test('registers the secret and only the update kinds Nuphos reads', async () => {
    const client = serve([ok(true)])

    await client.setWebhook('https://example.test/telegram/webhook/42', 'shh')
    expect(seen[0]?.body).toMatchObject({
      url: 'https://example.test/telegram/webhook/42',
      secret_token: 'shh',
      allowed_updates: ['message', 'my_chat_member'],
    })
  })
})

describe('sendText', () => {
  test('keeps the topic and replies to a message', async () => {
    const client = serve([ok({ message_id: 7 })])
    const ids = await client.sendText({
      chatId: '-100',
      text: 'hi',
      threadId: 5,
      replyToMessageId: 3,
    })

    expect(ids).toEqual([7])
    expect(seen[0]?.body).toMatchObject({
      chat_id: '-100',
      text: 'hi',
      message_thread_id: 5,
      reply_parameters: { message_id: 3 },
    })
    expect(seen[0]?.body).not.toHaveProperty('parse_mode')
  })

  test('splits long text and replies only on the first part', async () => {
    const client = serve([ok({ message_id: 1 }), ok({ message_id: 2 })])
    const ids = await client.sendText({
      chatId: '1',
      text: 'a'.repeat(5000),
      threadId: 72,
      replyToMessageId: 9,
    })

    expect(ids).toEqual([1, 2])
    for (const request of seen) expect(request.body).toHaveProperty('message_thread_id', 72)
    expect(seen[1]?.body).not.toHaveProperty('reply_parameters')
  })

  test('a bot removed from the chat is forbidden', async () => {
    const client = serve([fail(403, 'Forbidden: bot was kicked')])
    const err = (await client
      .sendText({ chatId: '1', text: 'x' })
      .catch((e: unknown) => e)) as TelegramError

    expect(err.failure).toBe('forbidden')
  })
})

test('splitText cuts at 4096', () => {
  expect(splitText('a'.repeat(4096))).toHaveLength(1)
  expect(splitText('a'.repeat(8193))).toHaveLength(3)
})

test('splitText keeps a surrogate pair whole', () => {
  const chunks = splitText('a'.repeat(4095) + '😀')

  expect(chunks).toHaveLength(2)
  expect(chunks.every((chunk) => chunk.isWellFormed() && chunk.length <= 4096)).toBe(true)
})
