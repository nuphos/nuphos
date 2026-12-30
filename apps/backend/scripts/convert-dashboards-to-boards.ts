#!/usr/bin/env bun
// For #7457: copies each team Dashboard into a Board with the same id, keeping
// its schedule and last results, and stops the Dashboard's own schedule so its
// scripts do not run twice. The Dashboard and its data are otherwise left as
// they are. Dry run unless --apply; `--team <id>` limits it to one team. Running
// it again only converts what has not been converted.
//
// Left alone, and printed: private Dashboards (a Board is visible to the whole
// team), empty ones, and ones with more panels than a Board has runners.

import { ObjectId } from 'mongodb'

import { dashboardBoard } from '../src/lib/dashboards/board-conversion'
import {
  headCode,
  panelExecutionPrincipal,
  resolveLastSuccessfulPanelSnapshots,
} from '../src/lib/dashboards/exec/params'
import { isPersonal } from '../src/lib/dashboards/visibility'
import { closeDb, connectDb } from '../src/lib/db'
import { getTeamMembership } from '../src/lib/identity'
import { dashboardPanelAlerts, dashboardPanels, nuphosDashboards } from '../src/models'
import { boards } from '../src/models/boards'

import type { DashboardPanel, NuphosDashboard } from '../src/models'

const MAX_RUNNERS = 20

export type Skip = 'private' | 'empty' | 'too many panels'

export function skipReason(dashboard: NuphosDashboard, panels: DashboardPanel[]): Skip | null {
  if (isPersonal(dashboard)) return 'private'
  if (!panels.length) return 'empty'

  return panels.length > MAX_RUNNERS ? 'too many panels' : null
}

/** Panels whose script member can no longer run it: the Board keeps their last result only. */
async function panelsWithoutRunner(dashboard: NuphosDashboard, panels: DashboardPanel[]) {
  const teamId = dashboard.teamId.toHexString()
  let count = 0

  for (const panel of panels) {
    const author = panelExecutionPrincipal(panel, headCode(panel).authoredBy)
    const role = (await getTeamMembership(author, teamId))?.role

    if (role !== 'ADMINISTRATOR' && role !== 'EDITOR') count += 1
  }

  return count
}

export async function convertDashboard(
  dashboard: NuphosDashboard,
  panels: DashboardPanel[],
): Promise<void> {
  const preset = dashboard.rangePreset
  const last = await resolveLastSuccessfulPanelSnapshots(
    dashboard.teamId,
    panels,
    dashboard,
    preset,
  )

  try {
    await boards().insertOne(dashboardBoard(dashboard, panels, last))
  } catch (err) {
    // An earlier run wrote the Board and stopped before marking the Dashboard.
    if ((err as { code?: number }).code !== 11000) throw err
  }
  await nuphosDashboards().updateOne(
    { _id: dashboard._id },
    { $set: { convertedAt: new Date() }, $unset: { cadence: '', nextRefreshAt: '' } },
  )
}

export async function convertDashboards(options: { apply: boolean; teamId?: ObjectId }) {
  const counts = { converted: 0, private: 0, empty: 0, 'too many panels': 0, failed: 0 }
  const filter = {
    convertedAt: { $exists: false },
    ...(options.teamId ? { teamId: options.teamId } : {}),
  }

  // Loaded at once: there are few enough, and a cursor would time out on a long run.
  for (const dashboard of await nuphosDashboards().find(filter).toArray()) {
    const where = `team ${dashboard.teamId.toHexString()} dashboard ${dashboard._id.toHexString()}`

    try {
      const panels = await dashboardPanels()
        .find({ teamId: dashboard.teamId, dashboardId: dashboard._id })
        .toArray()
      const skip = skipReason(dashboard, panels)

      if (skip) {
        counts[skip] += 1
        console.log(`${where}: skipped, ${skip}`)
        continue
      }
      const stuck = await panelsWithoutRunner(dashboard, panels)
      const alerts = await dashboardPanelAlerts().countDocuments({
        panelId: { $in: panels.map((panel) => panel._id) },
        enabled: true,
      })

      if (options.apply) await convertDashboard(dashboard, panels)
      counts.converted += 1
      console.log(
        `${where}: ${String(panels.length)} panels, ${dashboard.cadence ?? 'no schedule'}` +
          (stuck ? `, ${String(stuck)} panels whose member can no longer run them` : '') +
          (alerts ? `, ${String(alerts)} alerts not carried over` : ''),
      )
    } catch (err) {
      counts.failed += 1
      console.log(`${where}: failed, ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return counts
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const teamFlag = process.argv.indexOf('--team')
  const teamId = teamFlag > 0 ? new ObjectId(process.argv[teamFlag + 1]) : undefined

  await connectDb()
  try {
    const counts = await convertDashboards({ apply, teamId })

    console.log(
      `${apply ? 'applied' : 'dry run, nothing written'}: ${String(counts.converted)} converted, ` +
        `skipped ${String(counts.private)} private, ${String(counts.empty)} empty, ` +
        `${String(counts['too many panels'])} with too many panels, ${String(counts.failed)} failed`,
    )
    if (counts.failed) process.exitCode = 1
  } finally {
    await closeDb()
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
