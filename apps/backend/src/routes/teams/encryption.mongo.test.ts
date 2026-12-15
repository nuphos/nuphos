// Turning on end-to-end encryption through Hono against a real MongoDB: only an administrator,
// only behind the backup gate, and once on it stays on.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { teamCapabilities } from '@/lib/team-encryption'
import { addVaultDevice, devices } from '@/lib/vault'
import { approveTeamRecipient, requestTeamKey, rotateTeamKey } from '@/lib/vault-team'
import { requireTeamMember } from '@/middleware/auth'

import { registerTeamEncryptionRoutes } from './encryption'

import type { TeamCapabilities } from '@/lib/identity/encryption'
import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()
const KEY = Buffer.alloc(32, 1).toString('base64')

const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? '')
  c.set('userEmail', 'admin@example.com')
  await next()
})
scoped.use('*', requireTeamMember())
registerTeamEncryptionRoutes(scoped)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

const enable = (actor: ObjectId) =>
  app.request(`/teams/${TEAM.toHexString()}/encryption`, {
    method: 'POST',
    headers: { 'x-test-user': actor.toHexString() },
  })

/** One more enrolled device of the administrator asking for the team key. */
async function device() {
  const { id } = await addVaultDevice(ADMIN.toHexString(), 'laptop', KEY)

  await devices().updateOne({ _id: id }, { $set: { state: 'enrolled' } })

  return (await requestTeamKey(TEAM.toHexString(), ADMIN.toHexString(), id)).id
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team encryption on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()

    await teams().insertOne({
      _id: TEAM,
      name: 'Acme test team',
      ownerID: ADMIN,
      members: [
        { userId: ADMIN, role: 'ADMINISTRATOR', joinedAt: now },
        { userId: EDITOR, role: 'EDITOR', joinedAt: now },
      ],
      createdAt: now,
      updatedAt: now,
    } as never)
    const first = await device()

    await rotateTeamKey(TEAM.toHexString(), ADMIN.toHexString(), true, 1, [
      { recipientId: first, wrapped: 'a1' },
    ])
  })
  afterAll(async () => {
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('only an administrator, and only once the team key is backed up', async () => {
    expect((await enable(EDITOR)).status).toBe(403)
    const refused = await enable(ADMIN)

    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      'vault_team_backup_required',
    )
    expect((await teams().findOne({ _id: TEAM }))?.encryption).toBeUndefined()
  })

  test('with a second personal device it turns on, and every plaintext feature turns off', async () => {
    const second = await device()

    await approveTeamRecipient(TEAM.toHexString(), ADMIN.toHexString(), second, [
      { version: 1, wrapped: 'a2' },
    ])
    const response = await enable(ADMIN)
    const body = (await response.json()) as {
      encryption: { state: string; since: string }
      capabilities: TeamCapabilities
    }

    expect(response.status).toBe(200)
    expect(body.encryption.state).toBe('enabling')
    expect(body.capabilities).toEqual({
      cloudSearch: false,
      pushPreviews: false,
      serverTitles: false,
      liveVoice: 'notice',
      channelBridges: false,
    })

    // Asking again changes nothing.
    const again = (await (await enable(ADMIN)).json()) as typeof body

    expect(again.encryption).toEqual(body.encryption)
    expect(await teamCapabilities(TEAM.toHexString())).toEqual(body.capabilities)
    expect((await teamCapabilities(new ObjectId().toHexString())).pushPreviews).toBe(true)
  })
})
