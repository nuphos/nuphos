// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, expect, test } from 'bun:test'

import { agentConversations } from '@/lib/agent/db'
import { closeDb, connectDb } from '@/lib/db'

import { restoreExternalChats } from './external-chats'

afterAll(async () => {
  if (!process.env.TEST_MONGODB_URI) return
  await agentConversations().deleteMany({ teamId: 't' })
  await closeDb()
})

test.skipIf(!process.env.TEST_MONGODB_URI)(
  'a record archived with its Bot is connected again; one holding a Task is not',
  async () => {
    await connectDb()
    const row = (sessionId: string, extra: Record<string, unknown>) => ({
      sessionId,
      userId: 'admin',
      teamId: 't',
      title: '',
      firstMessage: '',
      messageCount: 0,
      createdAt: new Date(),
      lastActiveAt: new Date(),
      ...extra,
    })
    const record = (sessionId: string, external: 'slack' | 'telegram', agent: string) =>
      row(sessionId, {
        kind: 'channel',
        external,
        agentSessionIds: [agent],
        archivedAt: new Date(),
      })

    await agentConversations().insertMany([
      row('bot', { avatar: '07-ada' }),
      row('task', {}),
      record('slack', 'slack', 'bot'),
      record('telegram', 'telegram', 'bot'),
      record('left', 'slack', 'task'),
      row('chat', { kind: 'channel', agentSessionIds: ['bot'], archivedAt: new Date() }),
    ])
    await restoreExternalChats()
    const rows = () => agentConversations().find({ teamId: 't' }).sort({ sessionId: 1 }).toArray()
    const once = await rows()

    await restoreExternalChats()

    expect(await rows()).toEqual(once)

    const archived = await agentConversations()
      .find({ teamId: 't', archivedAt: { $exists: true } })
      .toArray()

    expect(archived.map((one) => one.sessionId).sort((a, b) => a.localeCompare(b))).toEqual([
      'chat',
      'left',
    ])
  },
)
