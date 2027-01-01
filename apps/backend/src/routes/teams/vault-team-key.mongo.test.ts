// The team key routes' gates through Hono against a real MongoDB: roles, team binding and the
// request limits. The key's own rules are in `lib/vault-team.mongo.test.ts`.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { generateKeyPairSync, sign } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { addVaultDevice } from '@/lib/vault'
import { requireTeamMember } from '@/middleware/auth'

import { registerVaultTeamKeyRoutes } from './vault-team-key'

import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const OTHER_TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()
const OUTSIDER = new ObjectId()
const KEY = Buffer.alloc(32, 1).toString('base64')
const WRAPPED = Buffer.alloc(80, 2).toString('base64')

const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? '')
  await next()
})
scoped.use('*', requireTeamMember())
registerVaultTeamKeyRoutes(scoped)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

const at = (team: ObjectId, rest = '') => `/teams/${team.toHexString()}/vault/team-key${rest}`

function call(method: string, url: string, actor: ObjectId, body?: object) {
  return app.request(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': actor.toHexString() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

const laptops = new Map<ObjectId, string>()

/** `actor`'s enrolled device asks to hold `team`'s key; returns the recipient id. */
async function ask(team: ObjectId, actor: ObjectId) {
  const deviceId =
    laptops.get(actor) ?? (await addVaultDevice(actor.toHexString(), 'laptop', KEY)).id

  laptops.set(actor, deviceId)
  const response = await call('POST', at(team, '/recipients'), actor, { deviceId })

  expect(response.status).toBe(201)

  return ((await response.json()) as { recipient: { id: string } }).recipient.id
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team key routes on MongoDB', () => {
  let adminRecipient = ''
  let editorRecipient = ''

  beforeAll(async () => {
    await connectDb()
    const now = new Date()

    await teams().insertMany(
      [TEAM, OTHER_TEAM].map((_id) => ({
        _id,
        name: 'Acme test team',
        ownerID: ADMIN,
        members: [
          { userId: ADMIN, role: 'ADMINISTRATOR', joinedAt: now },
          { userId: EDITOR, role: 'EDITOR', joinedAt: now },
        ],
        createdAt: now,
        updatedAt: now,
      })) as never,
    )
    adminRecipient = await ask(TEAM, ADMIN)
    editorRecipient = await ask(TEAM, EDITOR)
  })
  afterAll(async () => {
    await teams().deleteMany({ _id: { $in: [TEAM, OTHER_TEAM] } })
    await closeDb()
  })

  test('only an administrator creates the first version', async () => {
    const first = { version: 1, wraps: [{ recipientId: adminRecipient, wrapped: WRAPPED }] }

    expect((await call('POST', at(TEAM, '/versions'), EDITOR, first)).status).toBe(403)
    expect((await call('POST', at(TEAM, '/versions'), ADMIN, first)).status).toBe(201)
  })

  test('only an administrator approves, and only a recipient of this team', async () => {
    const body = { wraps: [{ version: 1, wrapped: WRAPPED }] }
    const approve = (team: ObjectId, actor: ObjectId) =>
      call('POST', at(team, `/recipients/${editorRecipient}/approve`), actor, body)

    expect((await approve(TEAM, EDITOR)).status).toBe(403)
    expect((await approve(OTHER_TEAM, ADMIN)).status).toBe(404)
    expect((await approve(TEAM, ADMIN)).status).toBe(200)
  })

  test('a recipient is removed only within its own team', async () => {
    for (const [team, status] of [
      [OTHER_TEAM, 404],
      [TEAM, 204],
    ] as const)
      expect((await call('DELETE', at(team, `/recipients/${editorRecipient}`), ADMIN)).status).toBe(
        status,
      )
  })

  test('someone outside the team reaches none of it', async () => {
    expect((await call('GET', at(TEAM), OUTSIDER)).status).toBe(403)
    expect(
      (await call('POST', at(TEAM, '/recipients'), OUTSIDER, { deviceId: crypto.randomUUID() }))
        .status,
    ).toBe(403)
  })

  test('a malformed or oversized wrap is refused before anything is read', async () => {
    for (const wrapped of ['not base64!', 'A'.repeat(260), ''])
      expect(
        (
          await call('POST', at(TEAM, '/versions'), ADMIN, {
            version: 2,
            wraps: [{ recipientId: adminRecipient, wrapped }],
          })
        ).status,
      ).toBe(400)
    expect(
      (
        await call('POST', at(TEAM, `/recipients/${adminRecipient}/approve`), ADMIN, {
          wraps: [{ version: 1001, wrapped: WRAPPED }],
        })
      ).status,
    ).toBe(400)
  })

  test('a link comes with a holder value for every recipient, each of 32 bytes', async () => {
    const wrap = { recipientId: adminRecipient, wrapped: WRAPPED }
    const refused = async (body: object) =>
      expect(
        (await call('POST', at(TEAM, '/versions'), ADMIN, { version: 2, ...body })).status,
      ).toBe(400)

    await refused({ wraps: [wrap], link: KEY })
    await refused({ wraps: [{ ...wrap, holder: KEY }] })
    await refused({ wraps: [{ ...wrap, holder: KEY }], link: WRAPPED })
    await refused({ wraps: [{ ...wrap, holder: 'x' }], link: KEY })
  })

  test('only an administrator reaches the recovery code, and only with its signature', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const signingKey = Buffer.from(publicKey.export({ format: 'jwk' }).x ?? '', 'base64url')
    const set = {
      publicKey: Buffer.alloc(32, 3).toString('base64'),
      signingKey: signingKey.toString('base64'),
      wraps: [{ version: 1, wrapped: WRAPPED }],
    }
    const verifyAs = (actor: ObjectId, signature: string) =>
      call('POST', at(TEAM, '/recovery/verify'), actor, { signature })

    expect((await call('GET', at(TEAM, '/recovery'), EDITOR)).status).toBe(403)
    expect((await call('PUT', at(TEAM, '/recovery'), EDITOR, set)).status).toBe(403)
    for (const key of [KEY.slice(0, 40), Buffer.alloc(33).toString('base64'), 'x'.repeat(44)])
      for (const body of [
        { ...set, publicKey: key },
        { ...set, signingKey: key },
      ])
        expect((await call('PUT', at(TEAM, '/recovery'), ADMIN, body)).status).toBe(400)
    expect((await call('PUT', at(TEAM, '/recovery'), ADMIN, set)).status).toBe(200)
    const id = (
      (await (await call('GET', at(TEAM, '/recovery'), ADMIN)).json()) as {
        recovery: { id: string }
      }
    ).recovery.id
    const signature = sign(
      null,
      Buffer.from(`nuphos-e2e/v1 recovery|verify|${TEAM.toHexString()}|${id}`),
      privateKey,
    ).toString('base64')

    expect((await verifyAs(EDITOR, signature)).status).toBe(403)
    expect((await verifyAs(ADMIN, set.publicKey)).status).toBe(400)
    expect((await verifyAs(ADMIN, Buffer.alloc(64).toString('base64'))).status).toBe(409)
    const verified = await verifyAs(ADMIN, signature)

    expect(((await verified.json()) as { backup: { satisfied: boolean } }).backup.satisfied).toBe(
      true,
    )
    const view = (await (await call('GET', at(TEAM), EDITOR)).json()) as {
      backup: { satisfied: boolean }
    }

    expect(view.backup.satisfied).toBe(true)
  })

  test('what devices check is stored as sent and read back', async () => {
    const value = (n: number) => Buffer.alloc(32, n).toString('base64')
    const view = async () =>
      (await (await call('GET', at(TEAM), EDITOR)).json()) as {
        link: string
        recipients: { id: string; state: string }[]
      }
    const code = (await view()).recipients.find((r) => r.id !== adminRecipient)?.id ?? ''
    const next = {
      version: 2,
      link: value(10),
      wraps: [{ recipientId: adminRecipient, wrapped: WRAPPED, holder: value(11) }],
      waiting: [code],
    }
    const wraps = [1, 2].map((version) => ({ version, wrapped: WRAPPED }))

    expect((await call('POST', at(TEAM, '/versions'), ADMIN, next)).status).toBe(201)
    const editor = await ask(TEAM, EDITOR)

    expect(
      (
        await call('POST', at(TEAM, `/recipients/${editor}/approve`), ADMIN, {
          wraps,
          proofs: { holder: value(12), confirm: value(13) },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await call('PUT', at(TEAM, '/recovery'), ADMIN, {
          publicKey: value(3),
          signingKey: value(4),
          wraps,
          proofs: { holder: value(14), confirm: value(15) },
        })
      ).status,
    ).toBe(200)
    expect(await view()).toMatchObject({
      link: value(10),
      recipients: [
        { id: adminRecipient, holder: value(11) },
        { id: editor, holder: value(12), confirm: { version: 2, proof: value(13) } },
        { holder: value(14), confirm: { version: 2, proof: value(15) } },
      ],
    })
  })
})
