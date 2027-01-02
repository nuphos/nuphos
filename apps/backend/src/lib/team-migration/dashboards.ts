import { dashboardBoard, runnersByPanel } from '@/lib/dashboards/board-conversion'
import { dashboardPanels, nuphosDashboards } from '@/models'
import { boards } from '@/models/boards'
import { MAX_RUNNERS } from '@/routes/board-runners'

import type { ClientSession, ObjectId } from 'mongodb'

/**
 * An archive from before Boards replaced Dashboards can still hold Dashboards,
 * which no page shows, so each becomes a Board as it arrives. Empty ones and
 * ones with more panels than a Board has runners stay as they are.
 */
export async function convertImportedDashboards(teamId: ObjectId, session: ClientSession) {
  const converted = []

  for (const dashboard of await nuphosDashboards().find({ teamId }, { session }).toArray()) {
    const panels = await dashboardPanels()
      .find({ teamId, dashboardId: dashboard._id }, { session })
      .toArray()

    if (!panels.length || panels.length > MAX_RUNNERS) continue
    // An archive carries no results, so every runner starts empty.
    const board = dashboardBoard(dashboard, panels, new Map())

    await boards().insertOne(board, { session })
    await nuphosDashboards().updateOne(
      { _id: dashboard._id },
      { $set: { convertedAt: new Date() } },
      { session },
    )
    converted.push({
      boardId: dashboard._id.toHexString(),
      runnerOf: runnersByPanel(dashboard, panels, board),
    })
  }

  return converted
}
