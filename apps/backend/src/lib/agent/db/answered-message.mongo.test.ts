// A message sent again is skipped only when it already ran.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { agentMessages } from './shared'
import { hasBeenAnswered } from './transcript-read'

const SESSIONS: string[] = []

type Row = 'sent' | 'user' | 'reply' | 'cut short' | 'background' | 'background cut short'

async function answered(rows: Row[]): Promise<boolean> {
  const sessionId = new ObjectId().toHexString()

  SESSIONS.push(sessionId)
  await agentMessages().insertMany(
    rows.map((row, index) => ({
      sessionId,
      userId: 'owner',
      messageId: row === 'sent' ? 'sent' : `m${String(index)}`,
      index,
      role: row === 'sent' || row === 'user' ? ('user' as const) : ('assistant' as const),
      parts: row.endsWith('cut short') ? [{ type: 'turn-interrupted' }] : [{ type: 'text' }],
      ...(row.startsWith('background') ? { turnOrigin: 'autonomous' as const } : {}),
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
  )

  return hasBeenAnswered(sessionId, 'owner', 'sent')
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('whether a stored message was answered', () => {
  beforeAll(connectDb)
  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: { $in: SESSIONS } })
    await closeDb()
  })

  test.each<[Row[], boolean]>([
    [['sent', 'reply'], true],
    [['sent', 'reply', 'user', 'cut short'], true],
    [['sent', 'reply', 'background'], true],
    [['sent'], false],
    [['sent', 'user', 'reply'], false],
    [['sent', 'cut short'], false],
    // Handed to another replica, which adopted the turn and saw it fail.
    [['sent', 'reply', 'cut short'], false],
    [['sent', 'reply', 'background cut short'], false],
    [['sent', 'background'], false],
  ])('%p: %p', async (rows, expected) => {
    expect(await answered(rows)).toBe(expected)
  })

  test('one the conversation does not have was not', async () => {
    expect(await hasBeenAnswered(new ObjectId().toHexString(), 'owner', 'sent')).toBe(false)
  })
})
