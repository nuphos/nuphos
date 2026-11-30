// Team activity on a session with a long history (nuphos/nuphos#5462). Against a real
// MongoDB, reading its recent turns may fetch no message at all: the index answers it,
// however much older history the session has.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'

import { setupAgentIndexes } from './db/events'
import { agentConversations, agentMessages } from './db/shared'
import { readTeamTurns } from './team-turns'

const SESSION = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const TEAM = new ObjectId().toHexString()
const HISTORY = 5_000
const DAY = 24 * 60 * 60_000
const now = new Date()
const at = (msAgo: number) => new Date(now.getTime() - msAgo)

/** Documents the server read while `run` ran. */
async function documentsRead(run: () => Promise<unknown>): Promise<number> {
  const scanned = async () =>
    Number((await db().admin().serverStatus()).metrics.queryExecutor.scannedObjects)
  const before = await scanned()

  await run()

  return (await scanned()) - before
}

const message = (index: number, role: string, createdAt: Date) => ({
  sessionId: SESSION,
  userId: OWNER,
  messageId: `m${String(index)}`,
  index,
  role,
  parts: [{ type: 'text', text: 'x'.repeat(500) }],
  createdAt,
  updatedAt: createdAt,
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('team activity on a long session', () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
    // Startup does not wait for the messages' index builds; the test does.
    const built = async () =>
      (await agentMessages().indexExists('sessionId_1_createdAt_1_index_1_role_1')) &&
      (
        await db()
          .admin()
          .command({ currentOp: 1, msg: /^Index Build/ })
      ).inprog.length === 0

    while (!(await built())) await Bun.sleep(50)
    await agentConversations().insertOne({
      sessionId: SESSION,
      userId: OWNER,
      teamId: TEAM,
      title: 'long',
      createdAt: at(60 * DAY),
      lastActiveAt: at(0),
    } as never)
    // Two months of history, then one turn an hour ago, saved in one write: its
    // messages share a createdAt.
    await agentMessages().insertMany(
      Array.from({ length: HISTORY }, (_, index) =>
        message(index, index % 2 === 0 ? 'user' : 'assistant', at(60 * DAY - index * 60_000)),
      ) as never,
    )
    await agentMessages().insertMany([
      message(HISTORY, 'user', at(60 * 60_000)),
      message(HISTORY + 1, 'assistant', at(60 * 60_000)),
    ] as never)
  })
  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: SESSION })
    await agentConversations().deleteMany({ sessionId: SESSION })
    await closeDb()
  })

  test('reads the session alone, no message, and keeps one write in transcript order', async () => {
    let read: Awaited<ReturnType<typeof readTeamTurns>> = []
    const documents = await documentsRead(async () => {
      read = await readTeamTurns(TEAM, at(DAY).getTime(), now)
    })

    expect(documents).toBe(1)
    expect(read.map((r) => r.turns)).toEqual([
      [[at(60 * 60_000).getTime(), at(60 * 60_000).getTime()]],
    ])
  })
})
