// Adopting a handed-over turn asks whether a newer one began since the handoff.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { agentMessages } from './shared'
import { hasUserMessageSince } from './transcript-read'

const SESSION = new ObjectId().toHexString()
const HANDOFF = Date.now()

const store = (index: number, role: 'user' | 'assistant', createdAt: number) =>
  agentMessages().insertOne({
    sessionId: SESSION,
    userId: 'owner',
    messageId: `m${String(index)}`,
    index,
    role,
    parts: [{ type: 'text', text: 'hello' }],
    createdAt: new Date(createdAt),
    updatedAt: new Date(HANDOFF + 60_000),
  })

describe.skipIf(!process.env.TEST_MONGODB_URI)('a user message since the handoff', () => {
  beforeAll(connectDb)
  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: SESSION })
    await closeDb()
  })

  test('is one that began a turn after it, not a late write of the old turn', async () => {
    await store(0, 'user', HANDOFF - 60_000)
    await store(1, 'assistant', HANDOFF + 500)
    expect(await hasUserMessageSince(SESSION, new Date(HANDOFF))).toBe(false)

    await store(2, 'user', HANDOFF + 1_000)
    expect(await hasUserMessageSince(SESSION, new Date(HANDOFF))).toBe(true)
  })
})
