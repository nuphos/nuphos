// A team's key for end-to-end encrypted team data (nuphos/nuphos#7143): a 32-byte key made on
// a device, versioned, and stored only wrapped with the Vault's HPKE format for each approved
// recipient: a member's enrolled Vault device or computer, or the recovery key. Never seen here.
// This is how it is stored and who still counts; `vault-team.ts` changes it.
import { ObjectId } from 'mongodb'

import { db } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { devices } from '@/lib/vault'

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
  /** The approver's answer to this device's code, under the version it was approved at (#7143). */
  confirm?: { version: number; proof: string }
  /** The team's recovery key (#7144): no user or device; `userId` is empty. */
  recovery?: { signingKey: string; verifiedBy?: string; verifiedAt?: Date }
}

/** One recipient's copy of a version. `holder` is made with the newest version's key for its own. */
export type TeamKeyWrap = { recipientId: string; wrapped: string; holder?: string }

/** The team key at one version, wrapped for each recipient it was given to. */
export type TeamKeyDoc = {
  _id: string
  teamId: string
  version: number
  /** Made with this version's key over every earlier one. Older apps make versions without it. */
  link?: string
  wraps: TeamKeyWrap[]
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
  ...(doc.confirm ? { confirm: doc.confirm } : {}),
})

export const wrapView = ({ recipientId, wrapped }: TeamKeyWrap) => ({ recipientId, wrapped })
