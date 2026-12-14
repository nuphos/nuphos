// An end-to-end encrypted team's conversations keep no first message and get no title made
// from one (nuphos/nuphos#7147). Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing
// at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { agentConversations } from './shared'
import { syncConversationTranscriptUnlocked } from './transcript'

const PLAIN = new ObjectId()
const ENCRYPTED = new ObjectId()
const USER = new ObjectId().toHexString()
const FIRST = 'Rotate the staging database password tonight'

const sync = (teamId: ObjectId, title = '') =>
  syncConversationTranscriptUnlocked({
    sessionId: `titles-${teamId.toHexString()}`,
    userId: USER,
    teamId: teamId.toHexString(),
    title,
    firstMessage: FIRST,
    messages: [],
    agentRuntime: 'claude-code',
  })
const stored = (teamId: ObjectId) =>
  agentConversations().findOne({ sessionId: `titles-${teamId.toHexString()}` })

describe.skipIf(!process.env.TEST_MONGODB_URI)('titles in an encrypted team', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()
    const team = {
      name: 'Acme test team',
      ownerID: new ObjectId(USER),
      members: [],
      createdAt: now,
      updatedAt: now,
    }

    await teams().insertMany([
      { _id: PLAIN, ...team },
      { _id: ENCRYPTED, ...team, encryption: { state: 'enabling', since: now } },
    ] as never[])
  })
  afterAll(async () => {
    await teams().deleteMany({ _id: { $in: [PLAIN, ENCRYPTED] } })
    await agentConversations().deleteMany({ sessionId: { $regex: '^titles-' } })
    await closeDb()
  })

  test('a plaintext team is named after its first message', async () => {
    await sync(PLAIN)
    await sync(PLAIN)

    expect(await stored(PLAIN)).toMatchObject({ firstMessage: FIRST, title: FIRST })
  })

  test('an encrypted team keeps neither, on insert or on a later sync', async () => {
    expect(await sync(ENCRYPTED)).toEqual({ isNew: true })
    expect(await stored(ENCRYPTED)).toMatchObject({ firstMessage: '' })
    expect((await stored(ENCRYPTED))?.title).toBeUndefined()

    await sync(ENCRYPTED)
    expect(await stored(ENCRYPTED)).toMatchObject({ firstMessage: '' })
    expect((await stored(ENCRYPTED))?.title).toBeUndefined()

    // A title it is given is stored as given.
    await sync(ENCRYPTED, 'e2e1.1.c2VhbGVk')
    expect((await stored(ENCRYPTED))?.title).toBe('e2e1.1.c2VhbGVk')
  })
})
