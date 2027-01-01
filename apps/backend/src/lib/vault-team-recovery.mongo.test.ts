// The recovery code and the backup gate against a real MongoDB: the recovery key is one more
// recipient of every version, only a signature made with the code proves someone has it, a new
// code retires the old one, and a team counts as backed up with a verified code or two personal
// devices holding the latest version.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { addVaultDevice, removeVaultDevice } from '@/lib/vault'
import { approveTeamRecipient, getTeamKey, requestTeamKey, rotateTeamKey } from '@/lib/vault-team'
import {
  approvedWithCode,
  backupStatus,
  getTeamRecovery,
  setTeamRecovery,
  verifyTeamRecovery,
} from '@/lib/vault-team-recovery'
import { recipients } from '@/lib/vault-team-store'

const KEY = Buffer.alloc(32, 1).toString('base64')
const fails = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as { status: number; code: string }
  }
  throw new Error('expected a rejection')
}

const message = (parts: string[]) => Buffer.from(['nuphos-e2e/v1 recovery', ...parts].join('|'))

/** What a device derives from a recovery code: the public keys it sends, and a signer. */
function code() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x ?? '', 'base64url')

  return {
    publicKey: randomBytes(32).toString('base64'),
    signingKey: raw.toString('base64'),
    sign: (...parts: string[]) => sign(null, message(parts), privateKey).toString('base64'),
  }
}

const setCode = (
  teamId: string,
  adminId: string,
  { publicKey, signingKey }: ReturnType<typeof code>,
  wraps = [{ version: 1, wrapped: 'r1' }],
  proofs?: Parameters<typeof setTeamRecovery>[5],
) => setTeamRecovery(teamId, adminId, publicKey, signingKey, wraps, proofs)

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

  test('a code counts as a backup once a signature made with it comes back', async () => {
    const { teamId, admin } = await started()
    const [real, other] = [code(), code()]

    expect(await backupStatus(teamId)).toEqual({
      recoveryVerifiedAt: null,
      personalDevices: 1,
      satisfied: false,
    })
    expect((await fails(verifyTeamRecovery(teamId, admin.userId, 'AA=='))).status).toBe(404)
    await setCode(teamId, admin.userId, real)
    const id = (await getTeamRecovery(teamId))?.id ?? ''

    expect((await backupStatus(teamId)).satisfied).toBe(false)
    // The public keys every member can read prove nothing; nor does a signature for anything else.
    for (const signature of [
      real.publicKey,
      other.sign('verify', teamId, id),
      real.sign('verify', teamId, 'another-code'),
      real.sign('approve', teamId, id),
    ])
      expect((await fails(verifyTeamRecovery(teamId, admin.userId, signature))).code).toBe(
        'vault_team_recovery_mismatch',
      )
    await verifyTeamRecovery(teamId, admin.userId, real.sign('verify', teamId, id))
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
      (await fails(setCode(teamId, admin.userId, code(), [{ version: 2, wrapped: 'r' }]))).code,
    ).toBe('vault_team_versions_changed')
    await setCode(teamId, admin.userId, code())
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

  test('on a linked key a code comes with what the device that types it checks', async () => {
    const { teamId, admin } = await started()

    await rotateTeamKey(
      teamId,
      admin.userId,
      true,
      2,
      [{ recipientId: admin.recipientId, wrapped: 'a2', holder: 'h' }],
      { link: 'l' },
    )
    const wraps = [1, 2].map((version) => ({ version, wrapped: 'r' }))

    expect((await fails(setCode(teamId, admin.userId, code(), wraps))).code).toBe('client_outdated')
    expect(await getTeamRecovery(teamId)).toBeNull()
    await setCode(teamId, admin.userId, code(), wraps, { holder: 'rh', confirm: 'rc' })
    const recovery = await getTeamRecovery(teamId)
    const view = await getTeamKey(teamId, admin.userId)

    expect(recovery?.confirm).toEqual({ version: 2, proof: 'rc' })
    expect(view.recipients.find((r) => r.id === recovery?.id)?.holder).toBe('rh')
  })

  test('a new code retires the old one, and only a holder sets one', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)
    const [first, second] = [code(), code()]

    expect((await fails(setCode(teamId, other.userId, first))).code).toBe('vault_team_not_holder')
    await setCode(teamId, admin.userId, first)
    const firstId = (await getTeamRecovery(teamId))?.id ?? ''

    await verifyTeamRecovery(teamId, admin.userId, first.sign('verify', teamId, firstId))
    expect((await getTeamKey(teamId, admin.userId)).rotationRequired).toBe(false)
    await setCode(teamId, admin.userId, second)
    const replaced = await getTeamRecovery(teamId)

    expect(replaced?.publicKey).toBe(second.publicKey)
    expect(replaced?.verifiedAt).toBeUndefined()
    expect((await backupStatus(teamId)).satisfied).toBe(false)
    expect(
      (await fails(verifyTeamRecovery(teamId, admin.userId, first.sign('verify', teamId, firstId))))
        .code,
    ).toBe('vault_team_recovery_mismatch')
    // Version 1 still opens with the old code, so the next writer moves to a new version.
    expect((await getTeamKey(teamId, admin.userId)).rotationRequired).toBe(true)
  })

  test('an administrator with no device left gets back in only with the code', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)
    const [real, wrong] = [code(), code()]

    await setCode(teamId, admin.userId, real)
    const fresh = await newDevice(teamId, admin)
    const approve = (approverId: string, proof?: ReturnType<typeof approvedWithCode>) =>
      approveTeamRecipient(teamId, approverId, fresh.id, [{ version: 1, wrapped: 'n1' }], proof)
    const forDevice = (signer = real, recipientId = fresh.id) =>
      signer.sign('approve', teamId, recipientId, fresh.publicKey)

    for (const [approverId, signature] of [
      [admin.userId, undefined],
      [admin.userId, forDevice(wrong)],
      [admin.userId, forDevice(real, other.recipientId)],
      [admin.userId, real.sign('verify', teamId, fresh.id)],
      // The signature approves only the administrator's own device, not someone else's.
      [other.userId, forDevice()],
    ] as const)
      expect(
        (
          await fails(
            approve(
              approverId,
              signature === undefined ? undefined : approvedWithCode(teamId, approverId, signature),
            ),
          )
        ).code,
      ).toBe('vault_team_not_holder')
    await approve(admin.userId, approvedWithCode(teamId, admin.userId, forDevice()))
    expect(
      (await getTeamKey(teamId, admin.userId)).recipients.find((r) => r.id === fresh.id)?.state,
    ).toBe('approved')
  })
})
