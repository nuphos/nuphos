import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'

import { closeDb, connectDb } from '@/lib/db'

import { unwatchExternalRecords } from './external-records'
import { agentConversations } from './shared'

const userId = randomUUID()
const seed = (sessionId: string, fields = {}) =>
  agentConversations().insertOne({
    sessionId: `${userId}-${sessionId}`,
    userId,
    watcherIds: [userId],
    ...fields,
  } as never)
const watchers = async (sessionId: string) =>
  (await agentConversations().findOne({ sessionId: `${userId}-${sessionId}` }))?.watcherIds

describe.skipIf(!process.env.TEST_MONGODB_URI)('watchers left on external records', () => {
  beforeAll(async () => {
    await connectDb()
    await seed('slack', { external: 'slack' })
    await seed('telegram', { external: 'telegram' })
    await seed('mine')
  })

  afterAll(async () => {
    await agentConversations().deleteMany({ userId })
    await closeDb()
  })

  test('are dropped from those records only', async () => {
    await unwatchExternalRecords()

    expect(await watchers('slack')).toBeUndefined()
    expect(await watchers('telegram')).toBeUndefined()
    expect(await watchers('mine')).toEqual([userId])
  })
})
