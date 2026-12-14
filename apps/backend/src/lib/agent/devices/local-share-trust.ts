import { db } from '@/lib/db'

import type { Collection } from 'mongodb'

/** A teammate whose conversations run on an owner's computer without asking, until it expires. */
export type ShareTrust = {
  _id: string
  ownerId: string
  deviceId: string
  teamId: string
  actorId: string
  /** Absent when the owner trusts them until they take it back. */
  expiresAt?: Date
  createdAt: Date
}

export const shareTrusts = (): Collection<ShareTrust> =>
  db().collection<ShareTrust>('agent_device_share_trusts')

export async function setupShareTrustIndexes(): Promise<void> {
  await shareTrusts().createIndex(
    { ownerId: 1, deviceId: 1, teamId: 1, actorId: 1 },
    { unique: true, name: 'share_trust_unique' },
  )
  // An expired trust goes on its own; one without expiresAt stays until it is taken back.
  await shareTrusts().createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'share_trust_expiry' },
  )
}

/** The expiry index sweeps about once a minute, so an expired trust is checked here too. */
const live = (now: Date) => ({
  $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }],
})

/** Who the owner trusts on this computer in this team, soonest to expire last. */
export async function listShareTrusts(
  ownerId: string,
  deviceId: string,
  teamId: string,
  now: Date = new Date(),
): Promise<ShareTrust[]> {
  return shareTrusts()
    .find({ ownerId, deviceId, teamId, ...live(now) })
    .sort({ createdAt: -1 })
    .limit(500)
    .toArray()
}

/** Takes the trust back from these people on this computer, or from everyone. */
export async function dropShareTrusts(
  ownerId: string,
  deviceId: string,
  teamId: string,
  actorIds?: string[],
): Promise<void> {
  await shareTrusts().deleteMany({
    ownerId,
    deviceId,
    teamId,
    ...(actorIds ? { actorId: { $in: actorIds } } : {}),
  })
}

/** Trusts a person gave or was given in this team, so none carries over if they rejoin. */
export async function dropMemberShareTrusts(teamId: string, userId: string): Promise<void> {
  await shareTrusts().deleteMany({ teamId, $or: [{ actorId: userId }, { ownerId: userId }] })
}

/**
 * Every team's trusts on this computer. Their team is not named, because the
 * computer is going: a machine that registers again under the same id is a
 * stranger to everyone who trusted the one that left.
 */
export async function dropDeviceShareTrusts(
  ownerId: string,
  deviceId: string,
  teamId?: string,
): Promise<void> {
  await shareTrusts().deleteMany({ ownerId, deviceId, ...(teamId ? { teamId } : {}) })
}
