#!/usr/bin/env bun
// For #7457: copies each Dashboard into a Board with the same id, keeping
// its schedule and last results, stops the Dashboard's own schedule so its
// scripts do not run twice, and points home page pins of its panels at the
// Board's runners. Nothing else about the Dashboard or its data changes.
// Dry run unless --apply; `--team <id>` limits it to one team. Reruns skip it.
//
// A personal Dashboard becomes a private Board that only its creator can read.
//
// Left alone, and printed: empty Dashboards, and ones with more panels than a
// Board has runners. A personal Dashboard whose creator left the team converts
// too: Administrators hold both it and its private Board.
//
// Deploy first: Board visibility (#8013), without which a private Board is shown
// to the whole team; a Board runner that can store a result as large as a panel's
// (#9039), without which a runner's first failure drops a copied result over
// 16 KiB; and a backend with home page runner cards (#9150), which the moved
// pins become. An older backend still reads a moved layout but refuses every
// later save of it (400), and an older desktop does not show the moved pins.
//
// Pins move only with a conversion. A Dashboard converted by a version of this
// script that did not move pins is skipped, so its pins stay on panels that no
// longer refresh: pin the Board's runners by hand, or undo and convert again,
// which drops changes made to the Board since. A desktop with the home page
// already open saves its whole layout, so its next change puts the old panel
// pins back, and a rerun does not move them again.
//
// A Dashboard made private after its transaction started stays a team Board:
// delete that Board. To undo a run, delete the converted Boards' documents from
// the database (deleting in the app keeps an empty document under the same id,
// and converting again then fails), then on each of those Dashboards remove
// `convertedAt` and, where it has a `cadence`, set `nextRefreshAt` to a past
// time. Moved home pins are not moved back: restore `team_home_layouts` from a
// backup taken before the run. --apply needs a replica set.

import { parseArgs } from 'node:util'

import { BSON, ObjectId } from 'mongodb'

import { creatorInTeam } from '../src/lib/boards/holder'
import { canEditBoard } from '../src/lib/boards/visibility'
import {
  dashboardBoard,
  orderedPanels,
  withRunnerPins,
} from '../src/lib/dashboards/board-conversion'
import { resolveLastSuccessfulPanelSnapshots } from '../src/lib/dashboards/exec/params'
import { closeDb, connectDb, withTransaction } from '../src/lib/db'
import { getTeamMembership } from '../src/lib/identity'
import {
  dashboardPanelAlerts,
  dashboardPanels,
  nuphosDashboards,
  teamHomeLayouts,
} from '../src/models'
import { boards } from '../src/models/boards'
import { MAX_RUNNERS } from '../src/routes/board-runners'

import type { ClientSession, Filter } from 'mongodb'

import type { DashboardPanel, NuphosDashboard } from '../src/models'
import type { Board } from '../src/models/boards'

const MAX_BOARD_BYTES = 16 * 1024 * 1024

export type Skip = 'empty' | 'too many panels'

/** Runners whose script member can no longer run them: the Board keeps their last result only. */
async function panelsWithoutRunner(board: Board) {
  let count = 0

  for (const runner of board.runners ?? []) {
    const role = (await getTeamMembership(runner.authoredBy, board.teamId))?.role
    const author = role && { userId: runner.authoredBy, role }

    // The same test a runner applies before it runs.
    if (
      !author ||
      author.role === 'VIEWER' ||
      !canEditBoard(board, author, await creatorInTeam(board.teamId, board, author))
    )
      count += 1
  }

  return count
}

/** A Dashboard that may be converted: one that has not been yet. */
const convertible = (filter: Filter<NuphosDashboard>): Filter<NuphosDashboard> => ({
  ...filter,
  convertedAt: { $exists: false },
})

type Plan = { board: Board; panels: DashboardPanel[]; layouts: number } | { skip: Skip }

/** The home layouts that pin this Dashboard's panels, rewritten to pin its runners. */
async function movePins(
  dashboard: NuphosDashboard,
  panels: DashboardPanel[],
  board: Board,
  apply: boolean,
  session?: ClientSession,
) {
  const boardId = dashboard._id.toHexString()
  const runnerOf = new Map(
    orderedPanels(dashboard, panels).map((panel, index) => [
      panel._id.toHexString(),
      board.runners![index]!.id,
    ]),
  )
  const saved = await teamHomeLayouts()
    .find({ teamId: dashboard.teamId, 'layout.panels.dashboardId': boardId }, { session })
    .toArray()
  let count = 0

  for (const { _id, layout } of saved) {
    const moved = withRunnerPins(layout, boardId, runnerOf)

    if (!moved) continue
    count += 1
    if (apply) {
      await teamHomeLayouts().updateOne(
        { _id },
        { $set: { layout: moved, updatedAt: new Date() } },
        { session },
      )
    }
  }

  return count
}

async function plan(
  dashboard: NuphosDashboard,
  apply: boolean,
  session?: ClientSession,
): Promise<Plan> {
  const panels = await dashboardPanels()
    .find({ teamId: dashboard.teamId, dashboardId: dashboard._id }, { session })
    .toArray()

  if (!panels.length) return { skip: 'empty' }
  if (panels.length > MAX_RUNNERS) return { skip: 'too many panels' }
  const last = await resolveLastSuccessfulPanelSnapshots(
    dashboard.teamId,
    panels,
    dashboard,
    dashboard.rangePreset,
  )
  const board = dashboardBoard(dashboard, panels, last)
  const bytes = BSON.calculateObjectSize(board)

  if (bytes > MAX_BOARD_BYTES) throw new Error(`its Board would be ${String(bytes)} bytes`)

  const layouts = await movePins(dashboard, panels, board, apply, session)

  return { board, panels, layouts }
}

/**
 * With `apply`, one transaction marks the Dashboard and writes its Board. The
 * mark comes first and only matches a Dashboard still convertible, so a failure
 * leaves no half of it.
 * Null when it is no longer convertible.
 */
async function convertDashboard(id: ObjectId, apply: boolean): Promise<Plan | null> {
  if (!apply) {
    const dashboard = await nuphosDashboards().findOne(convertible({ _id: id }))

    return dashboard ? plan(dashboard, false) : null
  }
  let result: Plan | null = null

  await withTransaction(async (session) => {
    const dashboard = await nuphosDashboards().findOneAndUpdate(
      convertible({ _id: id }),
      // `cadence` stays, so the schedule can be restored.
      { $set: { convertedAt: new Date() }, $unset: { nextRefreshAt: '' } },
      { session },
    )

    result = dashboard ? await plan(dashboard, true, session) : null
    if (result && 'board' in result) await boards().insertOne(result.board, { session })
    else await session.abortTransaction()
  })

  return result
}

export async function convertDashboards(options: { apply: boolean; teamId?: ObjectId }) {
  const counts = {
    converted: 0,
    private: 0,
    empty: 0,
    'too many panels': 0,
    changed: 0,
    failed: 0,
  }
  const scope = options.teamId ? { teamId: options.teamId } : {}

  // Loaded at once: there are few enough, and a cursor would time out on a long run.
  for (const { _id, teamId, cadence } of await nuphosDashboards()
    .find(convertible(scope), { projection: { teamId: 1, cadence: 1 } })
    .toArray()) {
    const where = `team ${teamId.toHexString()} dashboard ${_id.toHexString()}`

    try {
      const result = await convertDashboard(_id, options.apply)

      if (!result || 'skip' in result) {
        const reason = result?.skip ?? 'changed'

        counts[reason] += 1
        console.log(`${where}: skipped, ${result ? reason : 'deleted or converted meanwhile'}`)
        continue
      }
      const { panels, board, layouts } = result
      const stuck = await panelsWithoutRunner(board)
      const alerts = await dashboardPanelAlerts().countDocuments({
        panelId: { $in: panels.map((panel) => panel._id) },
        enabled: true,
      })

      counts.converted += 1
      if (board.visibility === 'private') counts.private += 1
      console.log(
        `${where}: ${String(panels.length)} panels, ${cadence ?? 'no schedule'}` +
          (layouts ? `, pinned on ${String(layouts)} home pages` : '') +
          (stuck ? `, ${String(stuck)} panels whose member can no longer run them` : '') +
          (alerts ? `, ${String(alerts)} alerts that will stop being checked` : ''),
      )
    } catch (err) {
      counts.failed += 1
      console.log(`${where}: failed, ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return counts
}

/** Throws on anything unknown: a mistyped `--team` must not widen the run to every team. */
export function parseArguments(argv: string[]): { apply: boolean; teamId?: ObjectId } {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: { apply: { type: 'boolean' }, team: { type: 'string' } },
  })
  const { apply = false, team } = values

  if (team === undefined) return { apply }
  if (!/^[0-9a-f]{24}$/iu.test(team)) throw new Error(`not a team id: "${team}"`)

  return { apply, teamId: new ObjectId(team) }
}

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2))

  await connectDb()
  try {
    const counts = await convertDashboards(options)

    console.log(
      `${options.apply ? 'applied' : 'dry run, nothing written'}: ${String(counts.converted)} converted, ` +
        `${String(counts.private)} of them private, skipped ${String(counts.empty)} empty, ` +
        `${String(counts['too many panels'])} with too many panels, ` +
        `${String(counts.changed)} changed meanwhile, ${String(counts.failed)} failed`,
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
