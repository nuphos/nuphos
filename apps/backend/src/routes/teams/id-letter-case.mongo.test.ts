// Ids are lowercase hex, stored and matched as strings.
import { randomBytes, randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'

import type { AdminVars } from '@/routes/admin/auth'

const { agentDevices } = await import('@/lib/agent/devices/store')
const { closeDb, connectDb } = await import('@/lib/db')
const { signInWithVerifiedEmail } = await import('@/lib/identity')
const { createUserSession, userSessions } = await import('@/lib/identity/sessions')
const { teams, users } = await import('@/lib/identity/shared')
const { addUserToTeam, createTeamForUser } = await import('@/lib/identity/teams')
const { registerAdminDirectoryRoutes } = await import('@/routes/admin/directory')
const { normalizeNuphosUserId } = await import('@/routes/slack/shared')
const { createRouter } = await import('@/routes/registry/router')
const { teamsRoutes } = await import('@/routes/teams')

const app = new Hono()

app.route('/teams', teamsRoutes)
const admin = new Hono<{ Variables: AdminVars }>()

registerAdminDirectoryRoutes(createRouter('/admin', admin))
app.route('/admin', admin)
app.onError(errorHandler)

const run = randomBytes(4).toString('hex')
const emails: [string, string] = [`case-owner-${run}@example.com`, `case-member-${run}@example.com`]
let ownerId = ''
let memberId = ''
let teamId = ''
let token = ''

const call = (method: string, path: string) =>
  app.request(path, { method, headers: { authorization: `Bearer ${token}` } })

describe.skipIf(!process.env.TEST_MONGODB_URI)('id letter case', () => {
  beforeAll(async () => {
    await connectDb()
    ownerId = (await signInWithVerifiedEmail(emails[0])).id
    memberId = (await signInWithVerifiedEmail(emails[1])).id
    teamId = (await createTeamForUser(ownerId, `Case ${run}`)).id
    await addUserToTeam(teamId, memberId, 'EDITOR')
    token = await createUserSession(ownerId)
  })

  afterAll(async () => {
    await agentDevices().deleteMany({ userId: ownerId })
    await userSessions().deleteMany({ userId: { $in: [ownerId, memberId] } })
    await teams().deleteOne({ _id: new ObjectId(teamId) })
    await users().deleteMany({ email: { $in: emails } })
    await closeDb()
  })

  test('a team route takes the team id as issued', async () => {
    expect((await call('GET', `/teams/${teamId}`)).status).toBe(200)
    expect((await call('GET', `/teams/${teamId.toUpperCase()}`)).status).toBe(403)
    expect((await call('DELETE', `/teams/${teamId.toUpperCase()}`)).status).toBe(403)
    expect((await teams().findOne({ _id: new ObjectId(teamId) }))?.deletedAt).toBeUndefined()
  })

  test('an admin MFA reset takes a user id in either letter case', async () => {
    await users().updateOne(
      { _id: new ObjectId(memberId) },
      {
        $set: {
          mfa: {
            totp: { v: 1, alg: 'A256GCM', keyId: '', iv: '', authTag: '', ciphertext: '' },
            enabledAt: new Date(),
            lastStep: 0,
            recoveryCodes: [],
          },
        },
      },
    )
    await createUserSession(memberId)

    const path = `/admin/directory/users/${memberId.toUpperCase()}/mfa-reset`

    expect((await call('POST', path)).status).toBe(200)
    expect(await userSessions().countDocuments({ userId: memberId })).toBe(0)
  })

  test('a role change takes a member id in either letter case', async () => {
    const response = await app.request(`/teams/${teamId}/members/${memberId.toUpperCase()}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'VIEWER' }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ member: { id: memberId, role: 'VIEWER' } })
  })

  test('a Slack user mapping reads a user id in either letter case', () => {
    expect(normalizeNuphosUserId(memberId.toUpperCase())).toBe(memberId)
  })

  test('member removal takes a member id in either letter case', async () => {
    const deviceId = randomUUID()

    await agentDevices().insertOne({
      userId: ownerId,
      deviceId,
      label: 'Laptop',
      platform: 'linux',
      allowLocalExec: true,
      access: [{ teamId, everyone: false, userIds: [memberId], managerIds: [] }],
      lastSeenAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const path = `/teams/${teamId}/members/${memberId.toUpperCase()}`

    expect((await call('DELETE', path)).status).toBe(204)
    const device = await agentDevices().findOne({ userId: ownerId, deviceId })

    expect((device?.access ?? []).flatMap((grant) => grant.userIds)).not.toContain(memberId)
  })
})
