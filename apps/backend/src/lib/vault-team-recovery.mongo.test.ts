// The recovery code and the backup gate against a real MongoDB: the recovery key is one more
// recipient of every version, a new code retires the old one, and a team counts as backed up
// with a verified code or two personal devices holding the latest version.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { addVaultDevice, removeVaultDevice } from '@/lib/vault'
import {
  approveTeamRecipient,
  getTeamKey,
  recipients,
  requestTeamKey,
  rotateTeamKey,
} from '@/lib/vault-team'
import {
  backupStatus,
  getTeamRecovery,
  setTeamRecovery,
  verifyTeamRecovery,
} from '@/lib/vault-team-recovery'

const KEY = Buffer.alloc(32, 1).toString('base64')
const CODE = Buffer.alloc(32, 2).toString('base64')
const OTHER_CODE = Buffer.alloc(32, 3).toString('base64')
const fails = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as { status: number; code: string }
  }
  throw new Error('expected a rejection')
}

/** A member of the team with one enrolled Vault device asking for the team key. */
async function member(teamId: string) {
  const userId = new ObjectId().toHexString()
  const device = await addVaultDevice(userId, 'laptop', KEY)

  await teams().updateOne(
    { _id: new ObjectId(teamId) },
    { $push: { members: { userId: new ObjectId(userId), role: 'EDITOR' } as never } },
  )
  const recipient = await requestTeamKey(teamId, userId, device.id)

  return { userId, deviceId: device.id, recipientId: recipient.id }
}

/** The administrator lost their only device and asks again from a new one. */
async function newDevice(teamId: string, admin: { userId: string; deviceId: string }) {
  await removeVaultDevice(admin.userId, admin.deviceId)
  const device = await addVaultDevice(admin.userId, 'new laptop', KEY)

  return requestTeamKey(teamId, admin.userId, device.id)
}

/** A team with an administrator holding version 1. */
async function started() {
  const _id = new ObjectId()

  await teams().insertOne({ _id, ownerID: new ObjectId(), members: [] } as never)
  const teamId = _id.toHexString()
  const admin = await member(teamId)

  await rotateTeamKey(teamId, admin.userId, true, 1, [
    { recipientId: admin.recipientId, wrapped: 'a1' },
  ])

  return { teamId, admin }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team recovery on a real database', () => {
  beforeAll(async () => {
    await connectDb()
  })
  afterAll(async () => {
    await closeDb()
  })

  test('a code counts as a backup once it is typed back', async () => {
    const { teamId, admin } = await started()

    expect(await backupStatus(teamId)).toEqual({
      recoveryVerifiedAt: null,
      personalDevices: 1,
      satisfied: false,
    })
    expect((await fails(verifyTeamRecovery(teamId, admin.userId, CODE))).status).toBe(404)
    await setTeamRecovery(teamId, admin.userId, CODE, [{ version: 1, wrapped: 'r1' }])
    expect((await backupStatus(teamId)).satisfied).toBe(false)
    expect((await fails(verifyTeamRecovery(teamId, admin.userId, OTHER_CODE))).code).toBe(
      'vault_team_recovery_mismatch',
    )
    await verifyTeamRecovery(teamId, admin.userId, CODE)
    const backup = await backupStatus(teamId)
    const recovery = await getTeamRecovery(teamId)

    expect(backup.satisfied).toBe(true)
    expect(backup.recoveryVerifiedAt).toBe(recovery?.verifiedAt ?? '')
    expect(recovery?.verifiedBy).toBe(admin.userId)
  })

  test('two personal devices holding the key count; computers do not', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)

    await approveTeamRecipient(teamId, admin.userId, other.recipientId, [
      { version: 1, wrapped: 'o1' },
    ])
    expect(await backupStatus(teamId)).toEqual({
      recoveryVerifiedAt: null,
      personalDevices: 2,
      satisfied: true,
    })
    await recipients().updateOne({ _id: other.recipientId }, { $set: { computer: true } })
    expect((await backupStatus(teamId)).satisfied).toBe(false)
  })

  test('the recovery key is a recipient of every version, rotations included', async () => {
    const { teamId, admin } = await started()

    expect(
      (await fails(setTeamRecovery(teamId, admin.userId, CODE, [{ version: 2, wrapped: 'r' }])))
        .code,
    ).toBe('vault_team_versions_changed')
    await setTeamRecovery(teamId, admin.userId, CODE, [{ version: 1, wrapped: 'r1' }])
    const id = (await getTeamRecovery(teamId))?.id ?? ''

    expect(
      (
        await fails(
          rotateTeamKey(teamId, admin.userId, true, 2, [
            { recipientId: admin.recipientId, wrapped: 'a2' },
          ]),
        )
      ).code,
    ).toBe('vault_team_recipients_changed')
    await rotateTeamKey(teamId, admin.userId, true, 2, [
      { recipientId: admin.recipientId, wrapped: 'a2' },
      { recipientId: id, wrapped: 'r2' },
    ])
    expect((await getTeamRecovery(teamId))?.wraps).toEqual([
      { version: 1, wrapped: 'r1' },
      { version: 2, wrapped: 'r2' },
    ])
    // Members see only their own wraps, never the recovery key's.
    const seen = await getTeamKey(teamId, admin.userId)

    expect(seen.versions.flatMap((v) => v.wraps.map((w) => w.wrapped))).toEqual(['a1', 'a2'])
  })

  test('a new code retires the old one, and only a holder sets one', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)

    expect(
      (await fails(setTeamRecovery(teamId, other.userId, CODE, [{ version: 1, wrapped: 'r' }])))
        .code,
    ).toBe('vault_team_not_holder')
    await setTeamRecovery(teamId, admin.userId, CODE, [{ version: 1, wrapped: 'r1' }])
    await verifyTeamRecovery(teamId, admin.userId, CODE)
    expect((await getTeamKey(teamId, admin.userId)).rotationRequired).toBe(false)
    await setTeamRecovery(teamId, admin.userId, OTHER_CODE, [{ version: 1, wrapped: 's1' }])
    const replaced = await getTeamRecovery(teamId)

    expect(replaced?.publicKey).toBe(OTHER_CODE)
    expect(replaced?.verifiedAt).toBeUndefined()
    expect((await backupStatus(teamId)).satisfied).toBe(false)
    // Version 1 still opens with the old code, so the next writer moves to a new version.
    expect((await getTeamKey(teamId, admin.userId)).rotationRequired).toBe(true)
  })

  test('an administrator with no device left gets back in with the code', async () => {
    const { teamId, admin } = await started()
    const without = await started()
    const asked = await newDevice(without.teamId, without.admin)

    expect(
      (
        await fails(
          approveTeamRecipient(without.teamId, without.admin.userId, asked.id, [
            { version: 1, wrapped: 'n1' },
          ]),
        )
      ).code,
    ).toBe('vault_team_not_holder')
    await setTeamRecovery(teamId, admin.userId, CODE, [{ version: 1, wrapped: 'r1' }])
    const fresh = await newDevice(teamId, admin)

    await approveTeamRecipient(teamId, admin.userId, fresh.id, [{ version: 1, wrapped: 'n1' }])
    expect(
      (await getTeamKey(teamId, admin.userId)).recipients.find((r) => r.id === fresh.id)?.state,
    ).toBe('approved')
  })
})
