import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'

import { externalPost } from '@/lib/agent/channel-external-post'
import { closeDb, connectDb, db } from '@/lib/db'

import { createTelegramClient } from './api'
import { postToTelegram } from './external-chat-post'
import { handleTelegramUpdate } from './inbound'
import * as installations from './installations'
import { withRegistration } from './registration'

import type { AgentConversation } from '@/lib/agent/db'

describe.skipIf(!process.env.TEST_MONGODB_URI)('Telegram delivery', () => {
  const sessionId = randomUUID()
  const record = { sessionId, userId: randomUUID(), senderId: randomUUID() }
  const botId = randomUUID()
  const key = `team:${randomUUID()}`
  const locks = () => db().collection<{ _id: string; until: Date }>('telegram_registration_locks')

  beforeAll(async () => {
    await connectDb()
    await db().collection('telegram_bots').insertOne({ botId, teamId: key })
    await db()
      .collection('telegram_chats')
      .insertOne({ botId, chatId: '-100', threadId: 0, externalChatId: sessionId })
  })
  afterAll(async () => {
    await locks().deleteOne({ _id: key })
    await db().collection('agent_messages').deleteMany({ sessionId })
    await db().collection('telegram_chats').deleteMany({ botId })
    await db().collection('telegram_bots').deleteOne({ botId })
    await closeDb()
  })

  test('a discovered chat stores its name with key shapes masked', async () => {
    const token = `ghp_${'A1b2C3d4E5'.repeat(4).slice(0, 36)}`
    const chat = { id: -200, type: 'supergroup' as const, title: `team ${token}` }

    await handleTelegramUpdate({ botId, teamId: key } as never, {
      update_id: 1,
      my_chat_member: { chat, new_chat_member: { status: 'member' } },
    })

    const stored = await db().collection('telegram_chats').findOne({ botId, chatId: '-200' })

    expect(stored?.title).toBe('team [REDACTED:github-token]')
  })

  test('an expired holder cannot release the replacement lease', async () => {
    const release = Promise.withResolvers<undefined>()
    const acquired = Promise.withResolvers<undefined>()
    const attempt = () => withRegistration(key, () => Promise.resolve('available'))
    const busy = { status: 409, code: 'telegram_registration_busy' }
    let replacement: Promise<unknown> | undefined

    try {
      await withRegistration(key, async () => {
        await expect(attempt()).rejects.toMatchObject(busy)
        await locks().updateOne({ _id: key }, { $set: { until: new Date(0) } })
        replacement = withRegistration(key, () => {
          acquired.resolve(undefined)

          return release.promise
        })
        await Promise.race([acquired.promise, replacement])
      })
      await expect(attempt()).rejects.toMatchObject(busy)
    } finally {
      release.resolve(undefined)
      await replacement
    }
    expect(await attempt()).toBe('available')
  })

  test('a retry resumes after the confirmed prefix and keeps its first message id', async () => {
    const requests: Record<string, unknown>[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        requests.push((await req.json()) as Record<string, unknown>)
        if (requests.length === 2) return new Response('{}', { status: 503 })

        return Response.json({ ok: true, result: { message_id: 100 + requests.length } })
      },
    })
    const client = createTelegramClient({ token: 'fixture', baseUrl: server.url.origin })
    const factory = spyOn(installations, 'clientForBot').mockReturnValue(client)
    const prefix = 'x'.repeat(4096)
    const send = () =>
      postToTelegram(record, `${prefix}end`, [], { id: 'tg:-100:9', authorName: 'Sam', text: 'hi' })

    try {
      await expect(send()).rejects.toMatchObject({ status: 503 })
      expect((await send()).id).toBe('tg:-100:101')
      expect(requests.map((r) => r.text)).toEqual([prefix, 'end', 'end'])
      expect(requests[2]).not.toHaveProperty('reply_parameters')
      // A completed send must not suppress another intentional post.
      expect((await send()).id).toBe('tg:-100:104')
    } finally {
      factory.mockRestore()
      await server.stop(true)
    }
  })

  test('a post is sent as the transcript stores it, before it is cut into messages', async () => {
    const texts: unknown[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        texts.push(((await req.json()) as { text: unknown }).text)

        return Response.json({ ok: true, result: { message_id: 200 + texts.length } })
      },
    })
    const client = createTelegramClient({ token: 'fixture', baseUrl: server.url.origin })
    const factory = spyOn(installations, 'clientForBot').mockReturnValue(client)
    const channel = { ...record, external: 'telegram' } as unknown as AgentConversation
    // Fictional.
    const key = `ghp_${'abcDEF123456'.repeat(3)}`
    const send = (text: string) =>
      externalPost(channel, { sessionId: record.senderId }, text, [], undefined)

    try {
      await send(`run with ${key}`)
      expect(texts).toEqual(['run with [REDACTED:github-token]'])
      // The key starts in the first message and would end in the second.
      await send(`${'x '.repeat(2040)}${key} done`)
      expect(texts.slice(1).join('')).toContain('[REDACTED:github-token]')
      expect(texts.join('')).not.toContain('ghp_')
    } finally {
      factory.mockRestore()
      await server.stop(true)
    }
  })

  test('whole forums follow the read batch or an explicit quote, fixed topics stay fixed', async () => {
    const sendText: ReturnType<typeof createTelegramClient>['sendText'] = () =>
      Promise.resolve([101])
    const client = { ...createTelegramClient({ token: 'fixture' }), sendText }
    const sent = spyOn(client, 'sendText')
    const factory = spyOn(installations, 'clientForBot').mockReturnValue(client)
    const answer = (cursor: number) => postToTelegram(record, 'reply', [], undefined, cursor)
    const message = (index: number, telegramThreadId: number) => ({
      ...record,
      index,
      messageId: `tg:-100:${String(index)}`,
      metadata: {
        version: 1,
        source: 'telegram',
        sentAt: new Date().toISOString(),
        sender: { type: 'user', id: 'abc', displayName: 'Sam' },
        telegramThreadId,
      },
    })

    try {
      await db()
        .collection('agent_messages')
        .insertMany([
          ...Array.from({ length: 52 }, (_, i) => message(i + 1, 0)),
          { ...record, index: 53, messageId: 'answer' },
          message(54, 72),
          message(55, 72),
          message(56, 98),
        ])
      await answer(52)
      expect(sent.mock.calls[0]?.[0]).not.toHaveProperty('threadId')
      const delivered = await answer(55)

      expect(sent.mock.calls[1]?.[0]).toMatchObject({ threadId: 72 })
      await expect(answer(56)).rejects.toMatchObject({ code: 'telegram_topic_required' })
      expect(sent).toHaveBeenCalledTimes(2)
      await postToTelegram(
        record,
        'reply',
        [],
        { id: 'tg:-100:56', authorName: 'Sam', text: 'hi' },
        56,
      )
      expect(sent.mock.calls[2]?.[0]).toMatchObject({ threadId: 98, replyToMessageId: 56 })
      await db()
        .collection('agent_messages')
        .insertOne({
          ...record,
          index: 57,
          messageId: delivered.id,
          metadata: {
            version: 1,
            source: 'agent.thread',
            sourceSessionId: 'bot',
            sender: { type: 'agent', id: 'bot', displayName: 'Bot' },
            sentAt: new Date().toISOString(),
            telegramThreadId: delivered.telegramThreadId,
          },
        })
      await postToTelegram(
        record,
        'follow-up',
        [],
        { id: delivered.id, authorName: 'Bot', text: 'reply' },
        57,
      )
      expect(sent.mock.calls[3]?.[0]).toMatchObject({ threadId: 72, replyToMessageId: 101 })
      await db()
        .collection('telegram_chats')
        .updateOne({ botId }, { $set: { threadId: 114 } })
      await answer(56)
      expect(sent.mock.calls[4]?.[0]).toMatchObject({ threadId: 114 })
    } finally {
      factory.mockRestore()
      sent.mockRestore()
    }
  })
})
