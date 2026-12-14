// The team key's recovery key and the backup gate (nuphos/nuphos#7144). An administrator's
// device makes a recovery code and shows it only there; the backend keeps the X25519 public key
// derived from it, as one more recipient of every version, and when an administrator last typed
// the code back and it matched. A team is backed up with a verified code, or with two personal
// devices (not computers) holding the current version.
import { randomUUID } from 'node:crypto'

import { AppError } from '@/lib/errors'
import { exclusive } from '@/lib/vault'
import {
  addToEveryVersion,
  current,
  keys,
  lockOf,
  recipients,
  requireHolder,
} from '@/lib/vault-team'

/** The recovery key's device id: the unique index keeps one per team. */
export const RECOVERY = 'recovery'

const sameKey = (a: string, b: string) => Buffer.from(a, 'base64').equals(Buffer.from(b, 'base64'))

async function recoveryOf(teamId: string) {
  return recipients().findOne({ teamId, deviceId: RECOVERY })
}

/** The recovery key, and for an administrator recovering, its wrap of every version. */
export async function getTeamRecovery(teamId: string) {
  const doc = await recoveryOf(teamId)

  if (!doc) return null
  const versions = await keys()
    .find({ teamId, 'wraps.recipientId': doc._id }, { projection: { version: 1, 'wraps.$': 1 } })
    .sort({ version: 1 })
    .toArray()

  return {
    id: doc._id,
    publicKey: doc.publicKey,
    createdBy: doc.approvedBy,
    createdAt: doc.createdAt.toISOString(),
    ...(doc.recovery?.verifiedAt
      ? { verifiedBy: doc.recovery.verifiedBy, verifiedAt: doc.recovery.verifiedAt.toISOString() }
      : {}),
    // The projection keeps only the recovery key's own wrap of each version.
    wraps: versions.flatMap((v) => v.wraps.map(({ wrapped }) => ({ version: v.version, wrapped }))),
  }
}

/**
 * A holder sets a new recovery key, with every version wrapped for it. It replaces the old one,
 * whose wraps then require a rotation, so a lost code stops opening anything written after it.
 */
export function setTeamRecovery(
  teamId: string,
  adminId: string,
  publicKey: string,
  wraps: { version: number; wrapped: string }[],
) {
  return exclusive(lockOf(teamId), async () => {
    requireHolder(adminId, await current(teamId))
    const id = randomUUID()
    const now = new Date()

    // Wrapped first: a refused or failed write keeps the old key.
    await addToEveryVersion(teamId, id, wraps)
    await recipients().deleteOne({ teamId, deviceId: RECOVERY })
    await recipients().insertOne({
      _id: id,
      teamId,
      userId: '',
      deviceId: RECOVERY,
      name: 'Recovery code',
      publicKey,
      computer: false,
      state: 'approved',
      createdAt: now,
      approvedBy: adminId,
      approvedAt: now,
      recovery: {},
    })
  })
}

/** An administrator typed the code back on a device, which derived this public key from it. */
export function verifyTeamRecovery(teamId: string, adminId: string, publicKey: string) {
  return exclusive(lockOf(teamId), async () => {
    const doc = await recoveryOf(teamId)

    if (!doc) throw new AppError(404, 'not_found', 'The team has no recovery code')
    if (!sameKey(doc.publicKey, publicKey))
      throw new AppError(
        409,
        'vault_team_recovery_mismatch',
        "That is not the team's recovery code",
      )
    await recipients().updateOne(
      { _id: doc._id },
      { $set: { recovery: { verifiedBy: adminId, verifiedAt: new Date() } } },
    )
  })
}

/** Whether losing every device would still leave a way back in; checked before plaintext goes. */
export async function backupStatus(teamId: string) {
  const live = await current(teamId)
  const latest = await keys().findOne({ teamId }, { sort: { version: -1 } })
  const holds = new Set(latest?.wraps.map((w) => w.recipientId))
  const recovery = live.find((r) => r.recovery && holds.has(r._id))
  const personalDevices = live.filter(
    (r) => !r.recovery && !r.computer && r.state === 'approved' && holds.has(r._id),
  ).length
  const recoveryVerifiedAt = recovery?.recovery?.verifiedAt?.toISOString() ?? null

  return {
    recoveryVerifiedAt,
    personalDevices,
    satisfied: recoveryVerifiedAt !== null || personalDevices >= 2,
  }
}
