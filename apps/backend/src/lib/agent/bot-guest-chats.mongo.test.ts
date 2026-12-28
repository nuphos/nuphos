// The chats teammates brought a Bot into are polled. Against a real MongoDB, finding them
// may read only the Bot's own chats, however many conversations its team holds.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'

import { botGuestChats } from './bot-guest-chats'
import { setupAgentIndexes } from './db/events'
import { agentConversations } from './db/shared'

const BOT = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const TEAM = new ObjectId().toHexString()
const OTHERS = 2_000

/** Documents the server read while `run` ran. */
async function documentsRead(run: () => Promise<unknown>): Promise<number> {
  const scanned = async () =>
    Number((await db().admin().serverStatus()).metrics.queryExecutor.scannedObjects)
  const before = await scanned()

  await run()

  return (await scanned()) - before
}

const conversation = (sessionId: string, fields: object) => ({
  sessionId,
  teamId: TEAM,
  userId: new ObjectId().toHexString(),
  title: sessionId,
  createdAt: new Date(),
  lastActiveAt: new Date(),
  ...fields,
})

describe.skipIf(!process.env.TEST_MONGODB_URI)("a Bot's teammate chats in a busy team", () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
    await agentConversations().insertMany([
      conversation(BOT, { userId: OWNER, avatar: {} }),
      conversation(`${BOT}-guest`, {
        kind: 'channel',
        guestSpans: [{ agentSessionId: BOT, from: new Date() }],
      }),
      ...Array.from({ length: OTHERS }, (_, i) =>
        conversation(`${BOT}-other-${String(i)}`, { kind: 'channel' }),
      ),
    ] as never)
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: TEAM })
    await closeDb()
  })

  test('finds them without reading the other conversations', async () => {
    let chats: Awaited<ReturnType<typeof botGuestChats>> = null
    const read = await documentsRead(async () => {
      chats = await botGuestChats(BOT, OWNER, TEAM)
    })

    expect(chats!.map((chat) => chat.sessionId)).toEqual([`${BOT}-guest`])
    expect(read).toBeLessThan(20)
  })
})
