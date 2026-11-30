import { ObjectId } from 'mongodb'

import { teams, users } from '@/lib/identity/shared'

/** The valid ObjectIds among `ids`; anything else names no account. */
function objectIds(ids: readonly string[]): ObjectId[] {
  return Array.from(
    new Set(ids.filter((id) => typeof id === 'string' && ObjectId.isValid(id))),
  ).map((id) => new ObjectId(id))
}

/**
 * Display names for user ids, read from the accounts themselves so they are
 * current. Deleted accounts still resolve; an unknown id is left out.
 */
export async function fetchDirectoryUsers(
  userIds: readonly string[],
): Promise<Record<string, { name: string; username: string; avatarURL: string }>> {
  const ids = objectIds(userIds)

  if (!ids.length) return {}
  const docs = await users()
    .find({ _id: { $in: ids } }, { projection: { name: 1, username: 1, avatarURL: 1 } })
    .toArray()
  const out: Record<string, { name: string; username: string; avatarURL: string }> = {}

  for (const doc of docs) {
    out[doc._id.toHexString()] = {
      name: doc.name ?? '',
      username: doc.username ?? '',
      avatarURL: doc.avatarURL ?? '',
    }
  }

  return out
}

/** Display names for team ids, read from the teams themselves. */
export async function fetchDirectoryTeams(
  teamIds: readonly string[],
): Promise<Record<string, { name: string; avatarUrl: string }>> {
  const ids = objectIds(teamIds)

  if (!ids.length) return {}
  const docs = await teams()
    .find({ _id: { $in: ids } }, { projection: { name: 1, avatarUrl: 1 } })
    .toArray()
  const out: Record<string, { name: string; avatarUrl: string }> = {}

  for (const doc of docs) {
    out[doc._id.toHexString()] = {
      name: doc.name ?? '',
      avatarUrl: doc.avatarUrl ?? '',
    }
  }

  return out
}
