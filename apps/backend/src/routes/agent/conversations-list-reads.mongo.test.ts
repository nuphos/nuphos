// The list is polled every few seconds, so a row whose messages are unchanged reads none.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { getConversations } from '@/lib/agent/db/conversations-list'
import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { appendTranscriptMessages } from '@/lib/agent/db/transcript'
import { closeDb, connectDb, db } from '@/lib/db'

import { serializeConversationList } from './conversations-list-view'

describe.skipIf(!process.env.TEST_MONGODB_URI)('conversation list message reads', () => {
  const id = () => randomUUID().replaceAll('-', '').slice(0, 24)
  const [teamId, userId] = [id(), id()]
  const chats = [randomUUID(), randomUUID(), randomUUID()]
  const rooms = [randomUUID(), randomUUID()]

  /** One list request: its rows' previews, and how often it asked for messages. */
  async function list(channels = false) {
    await db().command({ profile: 0 })
    await db().collection('system.profile').drop()
    await db().command({ profile: 2 })
    const page = await getConversations(userId, { teamId, channels })
    const rows = await serializeConversationList(
      page.conversations,
      { id: userId } as never,
      teamId,
      'en',
    )

    await db().command({ profile: 0 })

    return {
      previews: rows
        .map((row) => (row.lastMessage as { text: string }).text)
        .sort((a, b) => a.localeCompare(b)),
      reads: await db()
        .collection('system.profile')
        .countDocuments({ ns: `${db().databaseName}.agent_messages` }),
    }
  }

  const say = (sessionId: string, text: string) =>
    appendTranscriptMessages({
      sessionId,
      userId,
      teamId,
      title: 'Chat',
      firstMessage: text,
      messages: [{ id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text }] }],
    } as never)

  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertMany(
      [...chats, ...rooms].map((sessionId) => ({
        sessionId,
        userId,
        teamId,
        createdAt: new Date(),
        lastActiveAt: new Date(),
        ...(rooms.includes(sessionId) ? { kind: 'channel' } : {}),
      })) as never,
    )
    for (const sessionId of [...chats, ...rooms]) await say(sessionId, 'first')
  })
  afterAll(async () => {
    await Promise.all([
      agentConversations().deleteMany({ teamId }),
      agentMessages().deleteMany({ userId }),
    ])
    await closeDb()
  })

  test('unchanged rows read no messages, and a written one shows its new words', async () => {
    expect((await list()).reads).toBe(chats.length)
    expect(await list()).toEqual({ previews: ['first', 'first', 'first'], reads: 0 })

    await say(chats[0]!, 'second')

    expect(await list()).toEqual({ previews: ['first', 'first', 'second'], reads: 1 })
  })

  test('channel rows read neither their preview nor their faces again', async () => {
    expect((await list(true)).reads).toBe(rooms.length * 2)
    expect((await list(true)).reads).toBe(0)
  })
})
