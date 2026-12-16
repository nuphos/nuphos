// Sealed connector secrets and Admin approvals, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { closeDb, connectDb, db } from '@/lib/db'

import {
  grantConnectorChange,
  isSealedHandle,
  revokeConnectorChange,
  sealConnectorSecret,
  setupConnectorGrantIndexes,
  takeConnectorApproval,
  takeConnectorSecret,
} from './connector-grants'

const grants = () => db().collection<{ _id: string; expiresAt: Date }>('connector_grants')
const newScope = () => ({ teamId: randomUUID(), sessionId: randomUUID(), userId: randomUUID() })

describe.skipIf(!process.env.TEST_MONGODB_URI)('connector grants on a real database', () => {
  beforeAll(async () => {
    process.env.CUSTOM_MCP_BYOK_ENCRYPTION_KEY ??= 'b'.repeat(64)
    await connectDb()
    await setupConnectorGrantIndexes()
  })
  afterAll(async () => {
    await closeDb()
  })

  test('a sealed secret is stored encrypted and opens once, for its own scope only', async () => {
    const scope = newScope()
    const handle = await sealConnectorSecret(scope, 'plain-token-value')

    expect(isSealedHandle(handle)).toBe(true)
    expect(JSON.stringify(await grants().findOne({ _id: `secret:${handle}` }))).not.toContain(
      'plain-token-value',
    )

    for (const other of [
      { ...scope, teamId: randomUUID() },
      { ...scope, sessionId: randomUUID() },
      { ...scope, userId: randomUUID() },
    ])
      expect(await takeConnectorSecret(other, handle)).toBeNull()

    expect(await takeConnectorSecret(scope, handle)).toBe('plain-token-value')
    expect(await takeConnectorSecret(scope, handle)).toBeNull()
    expect(await grants().countDocuments({ _id: `secret:${handle}` })).toBe(0)
  })

  test('an expired secret does not open', async () => {
    const scope = newScope()
    const handle = await sealConnectorSecret(scope, 'value')

    await grants().updateOne({ _id: `secret:${handle}` }, { $set: { expiresAt: new Date(1) } })
    expect(await takeConnectorSecret(scope, handle)).toBeNull()
  })

  test('an approval is spent once, on the exact change, and can be revoked', async () => {
    const scope = newScope()
    const id = `nuphos-${randomUUID()}`

    await grantConnectorChange(scope, id, 'change-a')
    // Answering again does not replace what was approved.
    await grantConnectorChange(scope, id, 'change-b')
    expect(await takeConnectorApproval(scope, id, 'change-b')).toBe(false)
    expect(await takeConnectorApproval({ ...scope, sessionId: randomUUID() }, id, 'change-a')).toBe(
      false,
    )
    expect(await takeConnectorApproval(scope, id, 'change-a')).toBe(true)
    expect(await takeConnectorApproval(scope, id, 'change-a')).toBe(false)

    const revoked = `nuphos-${randomUUID()}`

    await grantConnectorChange(scope, revoked, 'change-a')
    await revokeConnectorChange(revoked)
    expect(await takeConnectorApproval(scope, revoked, 'change-a')).toBe(false)

    const expired = `nuphos-${randomUUID()}`

    await grantConnectorChange(scope, expired, 'change-a')
    await grants().updateOne({ _id: `change:${expired}` }, { $set: { expiresAt: new Date(1) } })
    expect(await takeConnectorApproval(scope, expired, 'change-a')).toBe(false)
  })

  test('grants carry a TTL index of about 15 minutes', async () => {
    const scope = newScope()
    const handle = await sealConnectorSecret(scope, 'value')
    const { expiresAt } = (await grants().findOne({ _id: `secret:${handle}` }))!
    const left = expiresAt.getTime() - Date.now()

    expect(left).toBeGreaterThan(14 * 60_000)
    expect(left).toBeLessThanOrEqual(15 * 60_000)
    expect(await grants().indexes()).toContainEqual(
      expect.objectContaining({ name: 'connector_grants_ttl', expireAfterSeconds: 0 }),
    )
  })
})
