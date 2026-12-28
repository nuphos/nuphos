// Authenticating a request is a read: it must leave no write in the oplog, and
// display names must still resolve, against a real database.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { MongoClient, ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'
import { authenticateToken } from '@/lib/identity/auth'
import { createUserSession } from '@/lib/identity/sessions'
import { teams, users } from '@/lib/identity/shared'
import { getTeamMembership } from '@/lib/identity/teams'

import { fetchDirectoryTeams, fetchDirectoryUsers } from './directory'

import type { Timestamp } from 'mongodb'

const USER = new ObjectId()
const TEAM = new ObjectId()
const userId = USER.toHexString()
const teamId = TEAM.toHexString()

describe.skipIf(!process.env.TEST_MONGODB_URI)('agent directory', () => {
  const client = new MongoClient(process.env.TEST_MONGODB_URI ?? '')
  const oplog = () => client.db('local').collection<{ ts: Timestamp; ns: string }>('oplog.rs')

  /** The namespaces `run` wrote to in the test database. */
  const writesDuring = async (run: () => Promise<unknown>): Promise<string[]> => {
    const [last] = await oplog().find().sort({ $natural: -1 }).limit(1).toArray()

    await run()
    // Give a fire-and-forget write time to land.
    await Bun.sleep(200)
    const entries = await oplog()
      .find({ ts: { $gt: last?.ts }, ns: { $regex: `^${db().databaseName}\\.` } })
      .toArray()

    return entries.map((entry) => entry.ns)
  }

  beforeAll(async () => {
    await connectDb()
    await client.connect()
    const createdAt = new Date('2026-01-01T00:00:00Z')

    await users().insertOne({
      _id: USER,
      email: 'ada@example.com',
      name: 'Ada',
      username: 'ada',
      avatarURL: '',
      language: 'en-US',
      createdAt,
      updatedAt: createdAt,
    })
    await teams().insertOne({
      _id: TEAM,
      name: 'Acme',
      avatarUrl: '',
      ownerID: USER,
      contactEmails: [],
      members: [{ userId: USER, role: 'ADMINISTRATOR', joinedAt: createdAt }],
      createdAt,
      updatedAt: createdAt,
    })
  })

  afterAll(async () => {
    await users().deleteOne({ _id: USER })
    await db()
      .collection('user_sessions')
      .deleteMany({ userId: String(USER) })
    await teams().deleteOne({ _id: TEAM })
    await client.close()
    await closeDb()
  })

  test('names come from the account, however long ago it last signed in', async () => {
    expect(await fetchDirectoryUsers([userId])).toEqual({
      [userId]: { name: 'Ada', username: 'ada', avatarURL: '' },
    })
    expect(await fetchDirectoryTeams([teamId])).toEqual({
      [teamId]: { name: 'Acme', avatarUrl: '' },
    })
  })

  test('an authenticated request writes nothing', async () => {
    const token = await createUserSession(String(USER))
    let identity: Awaited<ReturnType<typeof authenticateToken>> = null

    const written = await writesDuring(async () => {
      identity = await authenticateToken(token)
    })

    expect(identity).not.toBeNull()
    expect(written).toEqual([])
  })

  test('a team membership check writes nothing', async () => {
    let membership: Awaited<ReturnType<typeof getTeamMembership>> = null

    const written = await writesDuring(async () => {
      membership = await getTeamMembership(userId, teamId)
    })

    expect(membership).not.toBeNull()
    expect(written).toEqual([])
  })

  test('a profile or team change shows at once', async () => {
    await users().updateOne({ _id: USER }, { $set: { name: 'Ada Lovelace' } })
    await teams().updateOne({ _id: TEAM }, { $set: { name: 'Acme Labs' } })

    expect((await fetchDirectoryUsers([userId]))[userId]?.name).toBe('Ada Lovelace')
    expect((await fetchDirectoryTeams([teamId]))[teamId]?.name).toBe('Acme Labs')
  })

  test('ids that name no account are skipped', async () => {
    expect(await fetchDirectoryUsers(['not-an-id', new ObjectId().toHexString()])).toEqual({})
    expect(await fetchDirectoryTeams(['not-an-id'])).toEqual({})
  })
})
