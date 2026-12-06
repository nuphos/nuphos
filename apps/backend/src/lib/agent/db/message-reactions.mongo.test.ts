// Reactions against a real server: the add guard and the $pull by reactor (#5471).
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { setMessageReaction } from './message-reactions'
import { agentConversations, agentMessages } from './shared'

const SESSION = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const set = (emoji: string, id: string, action: 'add' | 'remove' = 'add') =>
  setMessageReaction({
    sessionId: SESSION,
    ownerUserId: OWNER,
    messageId: 'm',
    emoji,
    actor: { type: 'user', id, name: id },
    action,
  })

describe.skipIf(!process.env.TEST_MONGODB_URI)('message reactions on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertOne({
      sessionId: SESSION,
      userId: OWNER,
      title: 'Reactions',
      firstMessage: '',
      messageCount: 1,
      createdAt: new Date(),
      lastActiveAt: new Date('2026-12-01T00:00:00Z'),
    })
    await agentMessages().insertOne({
      sessionId: SESSION,
      userId: OWNER,
      messageId: 'm',
      index: 0,
      role: 'user',
      parts: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  })
  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: SESSION })
    await agentConversations().deleteMany({ sessionId: SESSION })
    await closeDb()
  })

  test('concurrent adds of one reaction store it once, and remove takes only that reactor’s', async () => {
    const results = await Promise.all([
      set('👍', 'a'),
      set('👍', 'a'),
      set('👍', 'a'),
      set('👍', 'b'),
    ])

    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(2)
    await set('🎉', 'a')
    await set('👍', 'a', 'remove')
    const message = await agentMessages().findOne({ sessionId: SESSION, messageId: 'm' })

    expect(message?.reactions?.map((r) => [r.emoji, r.by.id])).toEqual([
      ['👍', 'b'],
      ['🎉', 'a'],
    ])
  })

  test('only the transcript revision moves on the conversation', async () => {
    const conversation = await agentConversations().findOne({ sessionId: SESSION })

    expect(conversation).toMatchObject({
      messageCount: 1,
      lastActiveAt: new Date('2026-12-01T00:00:00Z'),
    })
    expect(conversation?.transcriptUpdatedAt).toBeInstanceOf(Date)
  })
})
