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

describe('files', () => {
  // The fake answers with what it was sent, so a test can read the multipart form.
  function serveForms() {
    const forms: { path: string; field: Map<string, unknown> }[] = []

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname

        if (path.includes('/file/')) return new Response(new Uint8Array([1, 2, 3]))
        const entries = [...(await req.formData()).entries()] as [string, unknown][]

        forms.push({ path, field: new Map(entries) })

        return ok({ message_id: 7 })
      },
    })

    return {
      forms,
      client: createTelegramClient({ token: TOKEN, baseUrl: `http://localhost:${server.port}` }),
    }
  }

  test('getFile gives the path, and null for a file over what a bot may read', async () => {
    const client = serve([
      ok({ file_path: 'photos/a.jpg', file_size: 10 }),
      ok({ file_path: 'documents/big.pdf', file_size: 21_000_000 }),
    ])

    expect(await client.getFile('a')).toEqual({ path: 'photos/a.jpg' })
    expect(await client.getFile('b')).toBeNull()
  })

  test('downloadFile reads the bytes from the file path under the token', async () => {
    const { client } = serveForms()

    expect(await client.downloadFile('photos/a.jpg')).toEqual(new Uint8Array([1, 2, 3]))
  })

  test('a failed download never carries the token', async () => {
    const client = createTelegramClient({ token: TOKEN, baseUrl: 'http://localhost:1' })
    const err = (await client.downloadFile('x').catch((e: unknown) => e)) as TelegramError

    expect(err.failure).toBe('unavailable')
    expect(err.message).not.toContain(TOKEN)
  })

  test('a small png goes as a photo and a pdf as a document, in its topic and as a reply', async () => {
    const { client, forms } = serveForms()
    const bytes = new Uint8Array([1])

    await client.sendFile({
      chatId: '-100',
      fileName: 'a.png',
      contentType: 'image/png',
      bytes,
      threadId: 5,
      replyToMessageId: 9,
    })
    await client.sendFile({
      chatId: '-100',
      fileName: 'r.pdf',
      contentType: 'application/pdf',
      bytes,
    })

    expect(forms.map((f) => f.path)).toEqual([
      `/bot${TOKEN}/sendPhoto`,
      `/bot${TOKEN}/sendDocument`,
    ])
    expect(forms[0]?.field.get('chat_id')).toBe('-100')
    expect(forms[0]?.field.get('message_thread_id')).toBe('5')
    expect(JSON.parse(String(forms[0]?.field.get('reply_parameters')))).toEqual({
      message_id: 9,
      allow_sending_without_reply: true,
    })
    expect((forms[0]?.field.get('photo') as Blob & { name: string }).name).toBe('a.png')
    expect((forms[1]?.field.get('document') as Blob & { name: string }).name).toBe('r.pdf')
  })

  test('a photo Telegram refuses is sent again as a document', async () => {
    const paths: string[] = []

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname

        paths.push(path)
        await req.formData()

        return path.endsWith('/sendPhoto')
          ? fail(400, 'Bad Request: PHOTO_INVALID_DIMENSIONS')
          : ok({ message_id: 8 })
      },
    })
    const client = createTelegramClient({
      token: TOKEN,
      baseUrl: `http://localhost:${server.port}`,
    })
    const id = await client.sendFile({
      chatId: '1',
      fileName: 'tall.png',
      contentType: 'image/png',
      bytes: new Uint8Array([1]),
    })

    expect(id).toBe(8)
    expect(paths).toEqual([`/bot${TOKEN}/sendPhoto`, `/bot${TOKEN}/sendDocument`])
  })

  test('a gif is a document, so it keeps its bytes', async () => {
    const { client, forms } = serveForms()

    await client.sendFile({
      chatId: '1',
      fileName: 'a.gif',
      contentType: 'image/gif',
      bytes: new Uint8Array([1]),
    })

    expect(forms[0]?.path).toBe(`/bot${TOKEN}/sendDocument`)
  })
})
