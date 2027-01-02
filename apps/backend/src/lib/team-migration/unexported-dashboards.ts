import { nuphosDashboards } from '@/models'

import type { ClientSession, ObjectId } from 'mongodb'

/**
 * The dashboards a team export leaves out, by id: personal ones are their
 * creators', and converted ones leave as the Boards they became.
 */
export async function unexportedDashboardIds(teamId: ObjectId, session: ClientSession) {
  const ids = new Set<string>()
  const cursor = nuphosDashboards().find(
    { teamId, $or: [{ visibility: 'personal' }, { convertedAt: { $exists: true } }] },
    { session, projection: { _id: 1 } },
  )

  try {
    for await (const row of cursor) ids.add(row._id.toHexString())
  } finally {
    await cursor.close()
  }

  return ids
}
