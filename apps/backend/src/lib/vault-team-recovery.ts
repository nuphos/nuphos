// The team key's recovery key and the backup gate (nuphos/nuphos#7144). An administrator's
// device makes a recovery code of at least 160 random bits and shows it only there. From the code
// it derives an X25519 key, one more recipient of every version, and an Ed25519 key whose
// signatures prove someone has the code: both public keys are all the backend keeps. A team is
// backed up with a code typed back and verified, or with two personal devices (not computers)
// holding the current version.
import { randomUUID, verify } from 'node:crypto'

import { AppError } from '@/lib/errors'
import { exclusive } from '@/lib/vault'
import { addToEveryVersion, requireHolder } from '@/lib/vault-team'
import { current, keys, lockOf, recipients } from '@/lib/vault-team-store'

import type { ApprovalProofs } from '@/lib/vault-team'
import type { RecipientDoc } from '@/lib/vault-team-store'

/** The recovery key's device id: the unique index keeps one per team. */
export const RECOVERY = 'recovery'

// SubjectPublicKeyInfo prefix for a raw 32-byte Ed25519 public key.
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

/** Whether the recovery code's signing key signed `parts`, in this domain. */
function signedWithCode(doc: RecipientDoc, signature: string, ...parts: string[]) {
  const key = Buffer.concat([ED25519_SPKI, Buffer.from(doc.recovery?.signingKey ?? '', 'base64')])

  try {
    return verify(
      null,
      Buffer.from(['nuphos-e2e/v1 recovery', ...parts].join('|')),
      { key, format: 'der', type: 'spki' },
      Buffer.from(signature, 'base64'),
    )
  } catch {
    return false
  }
}

/**
 * Lets an administrator with no device left approve their own new one: the code signed
 * `approve|teamId|recipientId|devicePublicKey`, so the signature approves only that device.
 */
export const approvedWithCode =
  (teamId: string, adminId: string, signature: string) =>
  (live: RecipientDoc[], target: RecipientDoc) => {
    const code = live.find((r) => r.recovery)

    return (
      target.userId === adminId &&
      code !== undefined &&
      signedWithCode(code, signature, 'approve', teamId, target._id, target.publicKey)
    )
  }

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
    ...(doc.confirm ? { confirm: doc.confirm } : {}),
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
  signingKey: string,
  wraps: { version: number; wrapped: string }[],
  proofs?: ApprovalProofs,
) {
  return exclusive(lockOf(teamId), async () => {
    requireHolder(adminId, await current(teamId))
    const id = randomUUID()
    const now = new Date()

    // Wrapped first: a refused or failed write keeps the old key.
    const confirm = await addToEveryVersion(teamId, id, wraps, proofs)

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
      ...(confirm && { confirm }),
      recovery: { signingKey },
    })
  })
}

/**
 * An administrator typed the code back, and their device signed `verify|teamId|recoveryId` with
 * it. The id is new with each code, so the signature counts only for the code it was made with.
 */
export function verifyTeamRecovery(teamId: string, adminId: string, signature: string) {
  return exclusive(lockOf(teamId), async () => {
    const doc = await recoveryOf(teamId)

    if (!doc) throw new AppError(404, 'not_found', 'The team has no recovery code')
    if (!signedWithCode(doc, signature, 'verify', teamId, doc._id))
      throw new AppError(
        409,
        'vault_team_recovery_mismatch',
        "That is not the team's recovery code",
      )
    await recipients().updateOne(
      { _id: doc._id },
      { $set: { 'recovery.verifiedBy': adminId, 'recovery.verifiedAt': new Date() } },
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
