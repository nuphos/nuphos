// A conversation's settings lines sit among its messages. Against a real
// MongoDB, placing them may not read the whole transcript.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { setupAgentIndexes } from '@/lib/agent/db/events'
import { agentMessages } from '@/lib/agent/db/shared'
import { closeDb, connectDb, db } from '@/lib/db'

import { conversationSettingsLines } from './settings-history-view'

const SESSION = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const HISTORY = 5_000
const START = Date.parse('2026-01-01T00:00:00Z')

// Message N is stored at second N.
const at = (second: number) => new Date(START + second * 1_000)
const change = (second: number, from: string, to: string) => ({
  at: at(second),
  actorId: OWNER,
  via: 'picker' as const,
  model: { from: { value: from }, to: { value: to } },
})

const scanned = async () =>
  Number((await db().admin().serverStatus()).metrics.queryExecutor.scannedObjects)

async function documentsRead(run: () => Promise<unknown>): Promise<number> {
  const before = await scanned()

  await run()

  return (await scanned()) - before
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('settings lines on a long conversation', () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
    // Not awaited by setup, and the read this checks depends on it.
    await agentMessages().createIndex({ sessionId: 1, createdAt: 1, index: 1, role: 1 })
    await agentMessages().insertMany(
      Array.from({ length: HISTORY }, (_, index) => ({
        sessionId: SESSION,
        userId: OWNER,
        messageId: `m${String(index)}`,
        index,
        role: 'user',
        parts: [],
        createdAt: at(index),
        updatedAt: at(index),
      })) as never,
    )
  })
  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: SESSION })
    await closeDb()
  })

  test('are placed without reading the messages between and after them', async () => {
    const settingsHistory = [
      change(10.5, 'a', 'b'),
      // No message since the change before: the two read as one.
      change(10.7, 'b', 'c'),
      // Messages came between.
      change(3_000.5, 'c', 'd'),
      // After the last message.
      change(HISTORY + 1, 'd', 'e'),
      change(HISTORY + 2, 'e', 'f'),
    ]
    let lines: Awaited<ReturnType<typeof conversationSettingsLines>> = []
    const read = await documentsRead(async () => {
      lines = await conversationSettingsLines(
        { sessionId: SESSION, userId: OWNER, settingsHistory },
        new Map(),
      )
    })

    expect(lines.map((line) => line.at)).toEqual(
      [at(10.7), at(3_000.5), at(HISTORY + 2)].map((time) => time.toISOString()),
    )
    expect(read).toBeLessThanOrEqual(settingsHistory.length)
  })
})
