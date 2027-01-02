import { nuphosDashboards } from '@/models'

import type { Exclusion } from './report'
import type { ClientSession, ObjectId } from 'mongodb'

/**
 * The dashboards a team export leaves out, by id: personal ones are their
 * creators', and converted ones leave as the Boards they became. A converted one
 * whose Board does not leave either is reported.
 */
export async function unexportedDashboardIds(
  teamId: ObjectId,
  session: ClientSession,
  exportedBoardIds: ReadonlySet<string>,
  exclusions: Exclusion[],
) {
  const ids = new Set<string>()
  const cursor = nuphosDashboards().find(
    { teamId, $or: [{ visibility: 'personal' }, { convertedAt: { $exists: true } }] },
    { session, projection: { _id: 1, visibility: 1 } },
  )

  try {
    for await (const row of cursor) {
      // The Board a dashboard became has its id.
      const id = row._id.toHexString()

      ids.add(id)
      if (row.visibility !== 'personal' && !exportedBoardIds.has(id))
        exclusions.push({
          category: 'converted-dashboard',
          sourceId: id,
          reason: 'This dashboard is now a Board that was deleted or is not shared with the team',
          nextAction: 'Share the Board with the team before exporting, or rebuild it',
        })
    }
  } finally {
    await cursor.close()
  }

  return ids
}
