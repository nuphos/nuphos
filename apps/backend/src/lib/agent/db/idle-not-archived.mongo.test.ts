// #9045 against a real MongoDB: the hourly sweep archives nothing, however long it sat idle.
// Runs when TEST_MONGODB_URI is set.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { sweepOnOneReplica } from '@/lib/agent/cleanup-sweep'
import { closeDb, connectDb } from '@/lib/db'

import { agentConversations } from './shared'

const teamId = randomUUID()
const idle = new Date('2020-01-01T00:00:00Z')

describe.skipIf(!process.env.TEST_MONGODB_URI)('idle conversations', () => {
  beforeAll(() => connectDb())
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId })
    await closeDb()
  })

  test('stay in the list after the sweep', async () => {
    await agentConversations().insertOne({
      sessionId: randomUUID(),
      teamId,
      userId: randomUUID(),
      title: 'Idle Task',
      firstMessage: '',
      messageCount: 1,
      createdAt: idle,
      lastActiveAt: idle,
    })

    expect(await sweepOnOneReplica()).toBe(true)
    expect(
      await agentConversations().countDocuments({ teamId, archivedAt: { $exists: true } }),
    ).toBe(0)
  })
})
