// The team key's rules against a real MongoDB: a version is wrapped for exactly the approved
// recipients, approval comes with wraps of every version, and leaving the team, removing a
// device or removing a recipient makes the next writer rotate.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { addVaultDevice, approveVaultDevice, removeVaultDevice } from '@/lib/vault'
import { getTeamKeyForComputer } from '@/lib/vault-computer'
import {
  approveTeamRecipient,
  getTeamKey,
  removeTeamRecipient,
  requestTeamKey,
  rotateTeamKey,
} from '@/lib/vault-team'
import { setTeamRecovery } from '@/lib/vault-team-recovery'

const KEY = Buffer.alloc(32, 1).toString('base64')
const fails = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as { status: number; code: string }
  }
  throw new Error('expected a rejection')
}

/** A team whose members are the given users, all active. */
async function team(...userIds: string[]) {
  const _id = new ObjectId()

  await teams().insertOne({
    _id,
    ownerID: new ObjectId(userIds[0]),
    members: userIds.map((id) => ({ userId: new ObjectId(id), role: 'EDITOR' })),
  } as never)

  return _id.toHexString()
}

/** A user with one enrolled Vault device, and that device's request to hold the team key. */
async function member(teamId: string) {
  const userId = new ObjectId().toHexString()
  const device = await addVaultDevice(userId, 'laptop', KEY)
  const recipient = await requestTeamKey(teamId, userId, device.id)

  return { userId, deviceId: device.id, recipientId: recipient.id }
}

const join = (teamId: string, userId: string) =>
  teams().updateOne(
    { _id: new ObjectId(teamId) },
    { $push: { members: { userId: new ObjectId(userId), role: 'EDITOR' } as never } },
  )
const wrapsFor = (...ids: string[]) =>
  ids.map((recipientId) => ({ recipientId, wrapped: `w${recipientId.slice(0, 8)}` }))

/** A team with an administrator holding version 1. */
async function started() {
  const teamId = await team(new ObjectId().toHexString())
  const admin = await member(teamId)

  await join(teamId, admin.userId)
  await rotateTeamKey(teamId, admin.userId, true, 1, wrapsFor(admin.recipientId))

  return { teamId, admin }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team key on a real database', () => {
  beforeAll(async () => {
    await connectDb()
  })
  afterAll(async () => {
    await closeDb()
  })

  test('only an administrator creates the first version, for their own devices', async () => {
    const teamId = await team(new ObjectId().toHexString())
    const a = await member(teamId)
    const b = await member(teamId)

    await join(teamId, a.userId)
    await join(teamId, b.userId)
    expect(
      (await fails(rotateTeamKey(teamId, a.userId, false, 1, wrapsFor(a.recipientId)))).status,
    ).toBe(403)
    expect(
      (
        await fails(
          rotateTeamKey(teamId, a.userId, true, 1, wrapsFor(a.recipientId, b.recipientId)),
        )
      ).code,
    ).toBe('vault_team_recipients_changed')
    await rotateTeamKey(teamId, a.userId, true, 1, wrapsFor(a.recipientId))
    const view = await getTeamKey(teamId, a.userId)

    expect(view.recipients.find((r) => r.id === a.recipientId)?.state).toBe('approved')
    expect(view.recipients.find((r) => r.id === b.recipientId)?.state).toBe('pending')
    expect(view.versions[0]?.wraps.map((w) => w.recipientId)).toEqual([a.recipientId])
    expect(view.rotationRequired).toBe(false)
  })

  test('approval carries a wrap of every version, from a holder', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)

    await join(teamId, other.userId)
    await rotateTeamKey(teamId, admin.userId, true, 2, wrapsFor(admin.recipientId))
    expect(
      (
        await fails(
          approveTeamRecipient(teamId, admin.userId, other.recipientId, [
            { version: 2, wrapped: 'x' },
          ]),
        )
      ).code,
    ).toBe('vault_team_versions_changed')
    expect(
      (
        await fails(
          approveTeamRecipient(teamId, other.userId, other.recipientId, [
            { version: 1, wrapped: 'x' },
            { version: 2, wrapped: 'y' },
          ]),
        )
      ).code,
    ).toBe('vault_team_not_holder')
    await approveTeamRecipient(teamId, admin.userId, other.recipientId, [
      { version: 1, wrapped: 'x' },
      { version: 2, wrapped: 'y' },
    ])
    const seen = await getTeamKey(teamId, other.userId)

    // Each member sees only the wraps for their own devices.
    expect(seen.versions.map((v) => v.wraps)).toEqual([
      [{ recipientId: other.recipientId, wrapped: 'x' }],
      [{ recipientId: other.recipientId, wrapped: 'y' }],
    ])
  })

  test('a rotation wraps for exactly the approved recipients, at the next version', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)

    await join(teamId, other.userId)
    expect(
      (await fails(rotateTeamKey(teamId, admin.userId, true, 3, wrapsFor(admin.recipientId)))).code,
    ).toBe('vault_team_version_changed')
    // A pending recipient gets the key only by approval.
    expect(
      (
        await fails(
          rotateTeamKey(
            teamId,
            admin.userId,
            true,
            2,
            wrapsFor(admin.recipientId, other.recipientId),
          ),
        )
      ).code,
    ).toBe('vault_team_recipients_changed')
    expect(
      (await fails(rotateTeamKey(teamId, other.userId, false, 2, wrapsFor(other.recipientId))))
        .code,
    ).toBe('vault_team_not_holder')
    await rotateTeamKey(teamId, admin.userId, true, 2, wrapsFor(admin.recipientId))
  })

  test('leaving the team ends a recipient and asks for a rotation that drops its wraps', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)

    await join(teamId, other.userId)
    await approveTeamRecipient(teamId, admin.userId, other.recipientId, [
      { version: 1, wrapped: 'x' },
    ])
    await teams().updateOne(
      { _id: new ObjectId(teamId), 'members.userId': new ObjectId(other.userId) },
      { $set: { 'members.$.deletedAt': new Date() } },
    )
    const before = await getTeamKey(teamId, admin.userId)

    expect(before.rotationRequired).toBe(true)
    expect(before.recipients.map((r) => r.id)).toEqual([admin.recipientId])
    expect(
      (
        await fails(
          rotateTeamKey(
            teamId,
            admin.userId,
            true,
            2,
            wrapsFor(admin.recipientId, other.recipientId),
          ),
        )
      ).code,
    ).toBe('vault_team_recipients_changed')
    await rotateTeamKey(teamId, admin.userId, true, 2, wrapsFor(admin.recipientId))
    const after = await getTeamKey(teamId, admin.userId)

    expect(after.rotationRequired).toBe(false)
    expect(after.versions.map((v) => v.wraps.map((w) => w.recipientId))).toEqual([
      [admin.recipientId],
      [admin.recipientId],
    ])
    // Back in the team, the same device asks again and waits for an approval.
    await teams().updateOne(
      { _id: new ObjectId(teamId), 'members.userId': new ObjectId(other.userId) },
      { $unset: { 'members.$.deletedAt': '' } },
    )
    expect((await getTeamKey(teamId, admin.userId)).recipients.map((r) => r.id)).toEqual([
      admin.recipientId,
    ])
    const again = await requestTeamKey(teamId, other.userId, other.deviceId)

    expect(again.state).toBe('pending')
    expect(again.id).not.toBe(other.recipientId)
  })

  test('a member rotates only when the key has to change', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)
    const third = await member(teamId)

    for (const { userId, recipientId } of [other, third]) {
      await join(teamId, userId)
      await approveTeamRecipient(teamId, admin.userId, recipientId, [{ version: 1, wrapped: 'x' }])
    }
    const everyone = wrapsFor(admin.recipientId, other.recipientId, third.recipientId)

    expect((await fails(rotateTeamKey(teamId, other.userId, false, 2, everyone))).code).toBe(
      'vault_team_rotation_not_required',
    )
    await removeTeamRecipient(teamId, third.userId, false, third.recipientId)
    await rotateTeamKey(
      teamId,
      other.userId,
      false,
      2,
      wrapsFor(admin.recipientId, other.recipientId),
    )
  })

  test('removing the Vault device or the recipient asks for a rotation', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)

    await join(teamId, other.userId)
    await approveTeamRecipient(teamId, admin.userId, other.recipientId, [
      { version: 1, wrapped: 'x' },
    ])
    // A second device lets the first leave the personal Vault.
    const spare = await addVaultDevice(other.userId, 'phone', KEY)

    await approveVaultDevice(other.userId, spare.id)
    await removeVaultDevice(other.userId, other.deviceId)
    expect((await getTeamKey(teamId, admin.userId)).rotationRequired).toBe(true)
    await rotateTeamKey(teamId, admin.userId, true, 2, wrapsFor(admin.recipientId))

    const phone = await requestTeamKey(teamId, other.userId, spare.id)

    await approveTeamRecipient(teamId, admin.userId, phone.id, [
      { version: 1, wrapped: 'x' },
      { version: 2, wrapped: 'y' },
    ])
    expect((await fails(removeTeamRecipient(teamId, randomUUID(), false, phone.id))).status).toBe(
      403,
    )
    await removeTeamRecipient(teamId, other.userId, false, phone.id)
    expect((await getTeamKey(teamId, admin.userId)).rotationRequired).toBe(true)
  })

  test('a computer reads only its own wraps, once its Vault device is approved', async () => {
    const { teamId, admin } = await started()
    const mac = { userId: new ObjectId().toHexString(), deviceId: 'mac-1' }
    const other = { ...mac, deviceId: 'mac-2' }
    const linked = await addVaultDevice(admin.userId, 'Studio Mac', KEY, mac)

    await approveVaultDevice(admin.userId, linked.id)
    const recipient = await requestTeamKey(teamId, admin.userId, linked.id)

    expect((await fails(getTeamKeyForComputer(teamId, mac))).status).toBe(404)
    await approveTeamRecipient(teamId, admin.userId, recipient.id, [{ version: 1, wrapped: 'm' }])
    const held = await getTeamKeyForComputer(teamId, mac)

    expect([held.userId, held.deviceId]).toEqual([admin.userId, linked.id])
    expect(held.link).toBeNull()
    expect(held.versions).toEqual([
      { version: 1, wraps: [{ recipientId: recipient.id, wrapped: 'm' }] },
    ])
    expect((await fails(getTeamKeyForComputer(teamId, other))).status).toBe(404)
    expect((await fails(getTeamKeyForComputer(await team(admin.userId), mac))).status).toBe(404)
  })

  test('a linked key keeps what devices check, and takes no change without it', async () => {
    const teamId = await team(new ObjectId().toHexString())
    const admin = await member(teamId)
    const other = await member(teamId)
    const held = (recipientId: string, version: number) => ({
      recipientId,
      wrapped: `w${String(version)}`,
      holder: `h${String(version)}:${recipientId}`,
    })
    const approval = [{ version: 1, wrapped: 'x' }]
    const own = async (userId: string, id: string) => {
      const view = await getTeamKey(teamId, userId)
      const found = view.recipients.find((r) => r.id === id)

      return { link: view.link, ...found }
    }

    for (const { userId } of [admin, other]) await join(teamId, userId)
    expect((await getTeamKey(teamId, admin.userId)).link).toBeNull()
    await rotateTeamKey(teamId, admin.userId, true, 1, [held(admin.recipientId, 1)], { link: 'l1' })
    expect(await own(other.userId, admin.recipientId)).toMatchObject({
      link: 'l1',
      holder: `h1:${admin.recipientId}`,
    })
    // An app from before this sends neither: it is told to update, and nothing changes.
    expect(
      (await fails(approveTeamRecipient(teamId, admin.userId, other.recipientId, approval))).code,
    ).toBe('client_outdated')
    expect(
      (await fails(rotateTeamKey(teamId, admin.userId, true, 2, wrapsFor(admin.recipientId)))).code,
    ).toBe('client_outdated')
    await approveTeamRecipient(teamId, admin.userId, other.recipientId, approval, undefined, {
      holder: 'h1',
      confirm: 'c1',
    })
    expect(await own(other.userId, other.recipientId)).toMatchObject({
      state: 'approved',
      holder: 'h1',
      confirm: { version: 1, proof: 'c1' },
    })

    // The answer to its code outlives a new version; the holder value is that version's own.
    await rotateTeamKey(
      teamId,
      admin.userId,
      true,
      2,
      [held(admin.recipientId, 2), held(other.recipientId, 2)],
      { link: 'l2' },
    )
    expect(await own(other.userId, other.recipientId)).toMatchObject({
      link: 'l2',
      holder: `h2:${other.recipientId}`,
      confirm: { version: 1, proof: 'c1' },
    })
    expect((await getTeamKey(teamId, other.userId)).versions.at(-1)?.wraps).toEqual([
      { recipientId: other.recipientId, wrapped: 'w2' },
    ])
  })

  test('an administrator may leave a device waiting for a new approval', async () => {
    const { teamId, admin } = await started()
    const other = await member(teamId)

    await join(teamId, other.userId)
    await approveTeamRecipient(teamId, admin.userId, other.recipientId, [
      { version: 1, wrapped: 'x' },
    ])
    await setTeamRecovery(teamId, admin.userId, KEY, KEY, [{ version: 1, wrapped: 'r' }])
    const code =
      (await getTeamKey(teamId, admin.userId)).recipients.find((r) => !r.userId)?.id ?? ''
    const next = (userId: string, isAdmin: boolean, keep: string, waiting: string[]) =>
      rotateTeamKey(
        teamId,
        userId,
        isAdmin,
        2,
        wrapsFor(keep).map((w) => ({ ...w, holder: 'h' })),
        { link: 'l', waiting },
      )

    // Everyone approved is named: none is left out by a list read too early.
    expect((await fails(next(admin.userId, true, admin.recipientId, [code]))).code).toBe(
      'vault_team_recipients_changed',
    )
    // Only an administrator takes it from someone, even when a new version is due.
    const gone = await addVaultDevice(admin.userId, 'gone', KEY)

    await approveVaultDevice(admin.userId, gone.id)
    const removed = await requestTeamKey(teamId, admin.userId, gone.id)

    await approveTeamRecipient(teamId, admin.userId, removed.id, [{ version: 1, wrapped: 'g' }])
    await removeTeamRecipient(teamId, admin.userId, true, removed.id)
    expect(
      (await fails(next(other.userId, false, other.recipientId, [admin.recipientId, code]))).status,
    ).toBe(403)

    await next(admin.userId, true, admin.recipientId, [other.recipientId, code])
    const after = await getTeamKey(teamId, other.userId)
    const waiting = after.recipients.find((r) => r.id === other.recipientId)

    expect(waiting?.state).toBe('pending')
    expect(waiting).not.toHaveProperty('approvedAt')
    expect(after.rotationRequired).toBe(false)
    expect(after.versions.flatMap((v) => v.wraps)).toEqual([])
    // A recovery code cannot ask again, so it is gone.
    expect(after.recipients.map((r) => r.id)).toEqual([admin.recipientId, other.recipientId])
    await approveTeamRecipient(
      teamId,
      admin.userId,
      other.recipientId,
      [1, 2].map((version) => ({ version, wrapped: 'again' })),
      undefined,
      { holder: 'h', confirm: 'c' },
    )
  })

  test('a device asks only for itself, and only when enrolled', async () => {
    const teamId = await team(new ObjectId().toHexString())
    const userId = new ObjectId().toHexString()
    const first = await addVaultDevice(userId, 'laptop', KEY)
    const pending = await addVaultDevice(userId, 'phone', KEY)

    expect((await fails(requestTeamKey(teamId, userId, pending.id))).status).toBe(404)
    expect(
      (await fails(requestTeamKey(teamId, new ObjectId().toHexString(), first.id))).status,
    ).toBe(404)
    const once = await requestTeamKey(teamId, userId, first.id)

    expect((await requestTeamKey(teamId, userId, first.id)).id).toBe(once.id)
  })
})
