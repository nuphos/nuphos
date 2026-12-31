// An end-to-end encrypted team stores no file, from a person's app or an agent's scripts.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { mintCliToken } from '@/lib/identity/cli-tokens'
import { teams, users } from '@/lib/identity/shared'
import { useStorage } from '@/lib/test/doubles/storage'
import { fileTransferAdmissions, fileTransferGroups, fileTransferItems } from '@/models'

import { agentSessions } from './agent-sessions'
import { teamsRoutes } from './teams'

const PLAIN = new ObjectId()
const ENCRYPTED = new ObjectId()
const USER = new ObjectId()
const app = new Hono()
let token = ''

app.route('/teams', teamsRoutes)
app.route('/agent-sessions', agentSessions)
app.onError(errorHandler)

useStorage({
  getStorageProvider: () => ({
    id: 's3',
    bucket: 'test',
    region: 'test',
    headObject: async () => ({ size: 1 }),
    presignUpload: async () => ({ url: 'https://upload.test', expiresAt: new Date() }),
  }),
})

const conversation = (teamId: ObjectId) => `files-${teamId.toHexString()}`

describe.skipIf(!process.env.TEST_MONGODB_URI)('files in an encrypted team', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()
    const team = {
      name: 'Acme test team',
      ownerID: USER,
      members: [{ userId: USER, role: 'OWNER', joinedAt: now }],
      createdAt: now,
      updatedAt: now,
    }

    await teams().insertMany([
      { _id: PLAIN, ...team },
      { _id: ENCRYPTED, ...team, encryption: { state: 'on', since: now } },
    ] as never[])
    await users().insertOne({
      _id: USER,
      email: 'fictional@example.test',
      name: 'Test',
      createdAt: now,
    } as never)
    await agentConversations().insertMany(
      [PLAIN, ENCRYPTED].map((teamId) => ({
        sessionId: conversation(teamId),
        userId: USER.toHexString(),
        teamId: teamId.toHexString(),
        createdAt: now,
        updatedAt: now,
      })) as never[],
    )
    token = (await mintCliToken({ kind: 'personal', userId: USER.toHexString(), name: 'test' }))
      .token
  })
  afterAll(async () => {
    await users().deleteOne({ _id: USER })
    await teams().deleteMany({ _id: { $in: [PLAIN, ENCRYPTED] } })
    await agentConversations().deleteMany({ userId: USER.toHexString() })
    await fileTransferGroups().deleteMany({ teamId: PLAIN })
    await fileTransferItems().deleteMany({ teamId: PLAIN })
    await fileTransferAdmissions().deleteMany({ _id: { $regex: `^${PLAIN.toHexString()}:` } })
    await closeDb()
  })

  test.each([
    ['a person', 'a plain', 201, 1],
    ['a person', 'an encrypted', 409, 0],
    ['an agent', 'a plain', 201, 2],
    ['an agent', 'an encrypted', 409, 0],
  ])('%s adding a file to %s team gets %i', async (who, kind, status, stored) => {
    const teamId = kind === 'a plain' ? PLAIN : ENCRYPTED
    const team = `/teams/${teamId.toHexString()}/file-transfers`
    const path = who === 'an agent' ? `/agent-sessions/${conversation(teamId)}${team}` : team
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ direction: 'download', files: [{ fileName: 'a.txt', size: 1 }] }),
    })

    expect(response.status).toBe(status)
    expect(await fileTransferGroups().countDocuments({ teamId })).toBe(stored)
  })

  test('a file admitted before encryption was turned on is not delivered after', async () => {
    const team = `/teams/${PLAIN.toHexString()}/file-transfers`
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    const post = (path: string, body = {}) =>
      app.request(`${team}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    const created = await post('', {
      direction: 'download',
      files: [{ fileName: 'a.txt', size: 1 }],
    })
    const { groupId } = (await created.json()) as { groupId: string }

    expect(created.status).toBe(201)
    await teams().updateOne(
      { _id: PLAIN },
      { $set: { encryption: { state: 'enabling', since: new Date() } } },
    )
    const finalized = await post(`/${groupId}/finalize`)

    expect(finalized.status).toBe(409)
    expect((await fileTransferGroups().findOne({ _id: new ObjectId(groupId) }))?.status).toBe(
      'pending',
    )
  })
})
