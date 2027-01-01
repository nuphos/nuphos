// Changes to a team's key (nuphos/nuphos#7143): who asks for it, who approves, and new versions.
// How it is stored is in `vault-team-store.ts`.
import { randomUUID } from 'node:crypto'

import { AppError } from '@/lib/errors'
import { devices, distinctWithin, exclusive } from '@/lib/vault'
import {
  MAX_TEAM_RECIPIENTS,
  current,
  keys,
  lockOf,
  recipientView,
  recipients,
  versions,
  wrapView,
} from '@/lib/vault-team-store'

import type { RecipientDoc, TeamKeyDoc, TeamKeyWrap } from '@/lib/vault-team-store'

/** What an approval says besides the wraps, both made with the newest version's key. */
export type ApprovalProofs = { holder: string; confirm: string }

/** Once the newest version is linked, every change to it says what devices check before using it. */
function requireProofs(latest: TeamKeyDoc | undefined, proof: string | undefined) {
  if (latest?.link && !proof)
    throw new AppError(409, 'client_outdated', 'Update Nuphos to change this team’s key')
}

/** The latest version was given to someone who no longer counts: rotate before writing under it. */
function needsRotation(latest: TeamKeyDoc | undefined, approved: RecipientDoc[]): boolean {
  const ids = new Set(approved.map((r) => r._id))

  return latest?.wraps.some((w) => !ids.has(w.recipientId)) ?? false
}

/** Recipients, and each version with only the wraps for the caller's own devices. */
export async function getTeamKey(teamId: string, userId: string) {
  const live = await current(teamId)
  const all = await versions(teamId)
  const mine = new Set(
    live.filter((r) => r.userId === userId && r.state === 'approved').map((r) => r._id),
  )

  const latest = all.at(-1)
  const holders = new Map(latest?.wraps.map((w) => [w.recipientId, w.holder]))

  return {
    recipients: live.map((r) => ({ ...recipientView(r), holder: holders.get(r._id) })),
    link: latest?.link ?? null,
    versions: all.map((doc) => ({
      version: doc.version,
      createdAt: doc.createdAt.toISOString(),
      wraps: doc.wraps.filter((w) => mine.has(w.recipientId)).map(wrapView),
    })),
    rotationRequired: needsRotation(
      latest,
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
  proofs?: ApprovalProofs,
) {
  return exclusive(lockOf(teamId), async () => {
    const live = await current(teamId)
    const target = live.find((r) => r._id === recipientId)

    if (!target) throw new AppError(404, 'not_found', 'Recipient not found')
    if (target.state !== 'pending')
      throw new AppError(409, 'vault_team_recipient_approved', 'Recipient is already approved')
    // Or, with no device left, an administrator proves they have the recovery code.
    if (!proof?.(live, target)) requireHolder(approverId, live)
    const confirm = await addToEveryVersion(teamId, recipientId, wraps, proofs)
    const approval = {
      state: 'approved' as const,
      approvedBy: approverId,
      approvedAt: new Date(),
      ...(confirm && { confirm }),
    }

    await recipients().updateOne({ _id: recipientId }, { $set: approval })

    return recipientView({ ...target, ...approval })
  })
}

/** Gives a recipient every version of the key, each wrapped for it; returns its `confirm`. */
export async function addToEveryVersion(
  teamId: string,
  recipientId: string,
  wraps: { version: number; wrapped: string }[],
  proofs?: ApprovalProofs,
): Promise<RecipientDoc['confirm']> {
  const all = await versions(teamId)

  const latest = all.at(-1)

  if (!latest) throw new AppError(409, 'vault_team_key_missing', 'Create the team key first')
  requireProofs(latest, proofs?.holder)
  const given = wraps.map((w) => String(w.version))
  const expected = all.map((v) => String(v.version))

  if (given.length !== expected.length || !distinctWithin(given, expected))
    throw new AppError(409, 'vault_team_versions_changed', 'Wrap every version, once each')
  for (const { version, wrapped } of wraps) {
    const holder = version === latest.version ? proofs?.holder : undefined

    await keys().updateOne(
      { teamId, version, 'wraps.recipientId': { $ne: recipientId } },
      { $push: { wraps: { recipientId, wrapped, ...(holder && { holder }) } } },
    )
  }

  return proofs && { version: latest.version, proof: proofs.confirm }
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
 * The next version of the team key, wrapped for the approved recipients. An administrator may
 * name some as `waiting` instead: they need an approval again. The first version comes from an
 * administrator, whose own devices it is wrapped for it approves.
 */
export function rotateTeamKey(
  teamId: string,
  userId: string,
  admin: boolean,
  version: number,
  wraps: TeamKeyWrap[],
  { link, waiting = [] }: { link?: string; waiting?: string[] } = {},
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
    requireProofs(latest, link)
    const approved = live.filter((r) => r.state === 'approved')

    if (!first) requireHolder(userId, live)
    // Versions are bounded, so only an administrator rotates when nobody has to.
    if (!first && !admin && !needsRotation(latest, approved))
      throw new AppError(409, 'vault_team_rotation_not_required', 'The team key is current')
    if (waiting.length && !admin)
      throw new AppError(403, 'forbidden', 'Only an administrator takes the key from a device')
    const allowed = (first ? live.filter((r) => r.userId === userId) : approved).map((r) => r._id)
    const named = [...ids, ...waiting]

    if (!ids.length || !distinctWithin(named, allowed) || (!first && named.length < allowed.length))
      throw new AppError(409, 'vault_team_recipients_changed', 'Wrap for each recipient once')
    const now = new Date()

    // Approved before the version exists, so a failure between the two leaves no keyless team.
    if (first)
      await recipients().updateMany(
        { _id: { $in: ids }, state: 'pending' },
        { $set: { state: 'approved', approvedBy: userId, approvedAt: now } },
      )
    await recipients().updateMany(
      { _id: { $in: waiting } },
      { $set: { state: 'pending' }, $unset: { approvedBy: '', approvedAt: '', confirm: '' } },
    )
    await keys().insertOne({
      _id: `${teamId}:${String(version)}`,
      teamId,
      version,
      ...(link && { link }),
      wraps,
      createdBy: userId,
      createdAt: now,
    })
    // Who no longer counts is forgotten, wraps of older versions included: back, they ask again.
    await keys().updateMany({ teamId }, { $pull: { wraps: { recipientId: { $nin: ids } } } })
    // A recovery code cannot ask again: a new one is made instead.
    await recipients().deleteMany({
      teamId,
      $or: [
        { _id: { $nin: live.map((r) => r._id) } },
        { recovery: { $exists: true }, state: 'pending' },
      ],
    })

    return { version, createdAt: now.toISOString() }
  })
}
