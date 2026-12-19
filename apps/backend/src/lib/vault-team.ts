// A team's key for end-to-end encrypted team data (nuphos/nuphos#7143): a 32-byte key made on
// a device, versioned, and stored only wrapped with the Vault's HPKE format for each approved
// recipient: a member's enrolled Vault device or computer, or the recovery key. Never seen here.
import { randomUUID } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { db } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { devices, distinctWithin, exclusive } from '@/lib/vault'

import type { Collection } from 'mongodb'

export const MAX_TEAM_RECIPIENTS = 500
/** Also the most wraps an approval carries: one of every version. */
export const MAX_TEAM_KEY_VERSIONS = 1000

export type RecipientDoc = {
  _id: string
  teamId: string
  userId: string
  /** The member's Vault device, whose key the team key is wrapped for. */
  deviceId: string
  name: string
  publicKey: string
  computer: boolean
  state: 'pending' | 'approved'
  createdAt: Date
  approvedBy?: string
  approvedAt?: Date
  /** The team's recovery key (#7144): no user or device; `userId` is empty. */
  recovery?: { signingKey: string; verifiedBy?: string; verifiedAt?: Date }
}

/** The team key at one version, wrapped for each recipient it was given to. */
type TeamKeyDoc = {
  _id: string
  teamId: string
  version: number
  wraps: { recipientId: string; wrapped: string }[]
  createdBy: string
  createdAt: Date
}

export const recipients = (): Collection<RecipientDoc> => db().collection('vault_team_recipients')
export const keys = (): Collection<TeamKeyDoc> => db().collection('vault_team_keys')

export async function setupVaultTeamIndexes(): Promise<void> {
  await Promise.all([
    recipients().createIndex({ teamId: 1, deviceId: 1 }, { unique: true }),
    keys().createIndex({ teamId: 1, version: 1 }, { unique: true }),
  ])
}

export const lockOf = (teamId: string) => `team:${teamId}`

async function activeMembers(teamId: string): Promise<Set<string>> {
  const team = ObjectId.isValid(teamId)
    ? await teams().findOne({ _id: new ObjectId(teamId), deletedAt: { $exists: false } })
    : null

  return new Set(
    (team?.members ?? []).filter((m) => !m.deletedAt).map((m) => m.userId.toHexString()),
  )
}

/**
 * The recipients that still count: their user is an active member and their Vault device is
 * still enrolled with the same key. Leaving the team or removing the device ends a recipient
 * by itself, whatever path did it, and the next rotation leaves it out.
 */
export async function current(teamId: string): Promise<RecipientDoc[]> {
  const all = await recipients().find({ teamId }).sort({ createdAt: 1 }).toArray()
  const members = await activeMembers(teamId)
  const enrolled = await devices()
    .find({ _id: { $in: all.map((r) => r.deviceId) }, state: 'enrolled' })
    .toArray()
  const byId = new Map(enrolled.map((d) => [d._id, d]))

  return all.filter((r) => {
    const device = byId.get(r.deviceId)

    return (
      Boolean(r.recovery) ||
      (members.has(r.userId) && device?.userId === r.userId && device.publicKey === r.publicKey)
    )
  })
}

export async function versions(teamId: string): Promise<TeamKeyDoc[]> {
  return keys().find({ teamId }).sort({ version: 1 }).toArray()
}

/** The latest version was given to someone who no longer counts: rotate before writing under it. */
function needsRotation(latest: TeamKeyDoc | undefined, approved: RecipientDoc[]): boolean {
  const ids = new Set(approved.map((r) => r._id))

  return latest?.wraps.some((w) => !ids.has(w.recipientId)) ?? false
}

export const recipientView = (doc: RecipientDoc) => ({
  id: doc._id,
  userId: doc.userId,
  deviceId: doc.deviceId,
  name: doc.name,
  publicKey: doc.publicKey,
  computer: doc.computer,
  state: doc.state,
  createdAt: doc.createdAt.toISOString(),
  ...(doc.approvedAt
    ? { approvedBy: doc.approvedBy, approvedAt: doc.approvedAt.toISOString() }
    : {}),
})

/** Recipients, and each version with only the wraps for the caller's own devices. */
export async function getTeamKey(teamId: string, userId: string) {
  const live = await current(teamId)
  const all = await versions(teamId)
  const mine = new Set(
    live.filter((r) => r.userId === userId && r.state === 'approved').map((r) => r._id),
  )

  return {
    recipients: live.map(recipientView),
    versions: all.map((doc) => ({
      version: doc.version,
      createdAt: doc.createdAt.toISOString(),
      wraps: doc.wraps.filter((w) => mine.has(w.recipientId)),
    })),
    rotationRequired: needsRotation(
      all.at(-1),
      live.filter((r) => r.state === 'approved'),
    ),
  }
}

/** One of the caller's enrolled Vault devices, a computer among them, asks to hold the team key. */
export function requestTeamKey(teamId: string, userId: string, deviceId: string) {
  return exclusive(lockOf(teamId), async () => {
    const device = await devices().findOne({ _id: deviceId, userId, state: 'enrolled' })

    if (!device) throw new AppError(404, 'not_found', 'Enrolled Vault device not found')
    const existing = await recipients().findOne({ teamId, deviceId })

    if (existing?.publicKey === device.publicKey) return recipientView(existing)
    // The same device id with another key is a stale request: start it over.
    if (existing) await recipients().deleteOne({ _id: existing._id })
    if ((await recipients().countDocuments({ teamId })) >= MAX_TEAM_RECIPIENTS)
      throw new AppError(409, 'vault_team_recipient_limit', 'The team key has too many recipients')
    const doc: RecipientDoc = {
      _id: randomUUID(),
      teamId,
      userId,
      deviceId,
      name: device.name,
      publicKey: device.publicKey,
      computer: Boolean(device.computer) && !device.desktop,
      state: 'pending',
      createdAt: new Date(),
    }

    await recipients().insertOne(doc)

    return recipientView(doc)
  })
}

export function requireHolder(userId: string, live: RecipientDoc[]) {
  if (!live.some((r) => r.userId === userId && r.state === 'approved'))
    throw new AppError(403, 'vault_team_not_holder', 'None of your devices holds the team key')
}

/**
 * An administrator's device approves a pending recipient by wrapping every version for it,
 * after comparing its fingerprint. The approval is stored only together with those wraps.
 */
export function approveTeamRecipient(
  teamId: string,
  approverId: string,
  recipientId: string,
  wraps: { version: number; wrapped: string }[],
  proof?: (live: RecipientDoc[], target: RecipientDoc) => boolean,
) {
  return exclusive(lockOf(teamId), async () => {
    const live = await current(teamId)
    const target = live.find((r) => r._id === recipientId)

    if (!target) throw new AppError(404, 'not_found', 'Recipient not found')
    if (target.state !== 'pending')
      throw new AppError(409, 'vault_team_recipient_approved', 'Recipient is already approved')
    // Or, with no device left, an administrator proves they have the recovery code.
    if (!proof?.(live, target)) requireHolder(approverId, live)
    await addToEveryVersion(teamId, recipientId, wraps)
    const approvedAt = new Date()

    await recipients().updateOne(
      { _id: recipientId },
      { $set: { state: 'approved', approvedBy: approverId, approvedAt } },
    )

    return recipientView({ ...target, state: 'approved', approvedBy: approverId, approvedAt })
  })
}

/** Gives a recipient every version of the key, each wrapped for it. */
export async function addToEveryVersion(
  teamId: string,
  recipientId: string,
  wraps: { version: number; wrapped: string }[],
) {
  const all = await versions(teamId)

  if (!all.length) throw new AppError(409, 'vault_team_key_missing', 'Create the team key first')
  const given = wraps.map((w) => String(w.version))
  const expected = all.map((v) => String(v.version))

  if (given.length !== expected.length || !distinctWithin(given, expected))
    throw new AppError(409, 'vault_team_versions_changed', 'Wrap every version, once each')
  for (const { version, wrapped } of wraps)
    await keys().updateOne(
      { teamId, version, 'wraps.recipientId': { $ne: recipientId } },
      { $push: { wraps: { recipientId, wrapped } } },
    )
}

/** Its owner or an administrator drops a recipient; the next writer rotates the key. */
export function removeTeamRecipient(
  teamId: string,
  actorId: string,
  admin: boolean,
  recipientId: string,
): Promise<void> {
  return exclusive(lockOf(teamId), async () => {
    const target = await recipients().findOne({ _id: recipientId, teamId })

    if (!target) throw new AppError(404, 'not_found', 'Recipient not found')
    if (!admin && target.userId !== actorId)
      throw new AppError(403, 'forbidden', 'Only its owner or an administrator removes a recipient')
    // Its old wraps stay until the next rotation, so `rotationRequired` still sees them.
    await recipients().deleteOne({ _id: recipientId })
  })
}

/**
 * The next version of the team key, wrapped for exactly the approved recipients. The first
 * one comes from an administrator, whose own pending devices it approves (trust on first use).
 */
export function rotateTeamKey(
  teamId: string,
  userId: string,
  admin: boolean,
  version: number,
  wraps: { recipientId: string; wrapped: string }[],
) {
  return exclusive(lockOf(teamId), async () => {
    const live = await current(teamId)
    const latest = (await versions(teamId)).at(-1)
    const first = !latest
    const ids = wraps.map((w) => w.recipientId)

    if (version !== (latest?.version ?? 0) + 1)
      throw new AppError(409, 'vault_team_version_changed', 'The team key changed since read')
    if (first && !admin)
      throw new AppError(403, 'forbidden', 'An administrator creates the team key')
    const approved = live.filter((r) => r.state === 'approved')

    if (!first) requireHolder(userId, live)
    // Versions are bounded, so only an administrator rotates when nobody has to.
    if (!first && !admin && !needsRotation(latest, approved))
      throw new AppError(409, 'vault_team_rotation_not_required', 'The team key is current')
    const owed = (first ? live.filter((r) => r.userId === userId) : approved).map((r) => r._id)

    if (!owed.length || ids.length !== owed.length || !distinctWithin(ids, owed))
      throw new AppError(409, 'vault_team_recipients_changed', 'Wrap for each recipient once')
    const now = new Date()

    // Approved before the version exists, so a failure between the two leaves no keyless team.
    if (first)
      await recipients().updateMany(
        { _id: { $in: ids }, state: 'pending' },
        { $set: { state: 'approved', approvedBy: userId, approvedAt: now } },
      )
    await keys().insertOne({
      _id: `${teamId}:${String(version)}`,
      teamId,
      version,
      wraps,
      createdBy: userId,
      createdAt: now,
    })
    // Who no longer counts is forgotten, wraps of older versions included: back, they ask again.
    await keys().updateMany({ teamId }, { $pull: { wraps: { recipientId: { $nin: ids } } } })
    await recipients().deleteMany({ teamId, _id: { $nin: live.map((r) => r._id) } })

    return { version, createdAt: now.toISOString() }
  })
}
