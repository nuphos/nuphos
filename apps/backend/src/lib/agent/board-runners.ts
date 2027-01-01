import { MongoServerError } from 'mongodb'

import { config } from '@/config'
import { jsonDataSchema, MAX_ITEMS } from '@/lib/agent/board-item-schema'
import { creatorInTeam } from '@/lib/boards/holder'
import { ACCESS_PROJECTION, canEditBoard } from '@/lib/boards/visibility'
import { PanelExecError } from '@/lib/dashboards/exec/errors'
import { emittedJson } from '@/lib/dashboards/exec/runtime-run'
import { authorUnavailable, runScript } from '@/lib/dashboards/exec/scheduler'
import { DASHBOARD_REFRESH_CADENCES, nextScheduledRefresh } from '@/lib/dashboards/refresh-cadence'
import { getTeamMembership } from '@/lib/identity'
import { logError, logEvent } from '@/lib/observability'
import { boards } from '@/models/boards'

import type { BoardAccessFields } from '@/lib/boards/visibility'
import type { BoardItem, BoardRunner } from '@/models/boards'
import type { ObjectId } from 'mongodb'

// A Board runner is a Dashboard panel script that writes into a Board item
// instead of a snapshot: the same executor, runtimes, token, limits and
// cadence slots. Its item has the runner's id, and the page reads it like any
// other item.

/** Covers both attempts `runScript` may make, plus the grace a panel run gets. */
const LEASE_MS = 2 * config.dashboards.execTimeoutMs + 60_000
const MAX_RUNS_PER_SWEEP = 50

/** `lease` is the `runningUntil` this run set: its writes match it, so a run that
 *  outlived its lease cannot release or overwrite the next one. */
type Claimed = {
  boardId: ObjectId
  teamId: string
  runner: BoardRunner
  /** Who sees and edits the board, as it was when the run was claimed. */
  access: BoardAccessFields
  lease: Date
  previous?: BoardItem
}

/** Take the runner's lease. Null when it is gone or a run is already in flight. */
async function claimRunner(
  boardId: ObjectId,
  teamId: string,
  runnerId: string,
): Promise<Claimed | null> {
  const now = new Date()
  const lease = new Date(now.getTime() + LEASE_MS)
  const board = await boards().findOneAndUpdate(
    {
      _id: boardId,
      teamId,
      deletedAt: { $exists: false },
      runners: {
        $elemMatch: {
          id: runnerId,
          $or: [{ runningUntil: { $exists: false } }, { runningUntil: { $lte: now } }],
        },
      },
    },
    { $set: { 'runners.$.runningUntil': lease } },
    {
      projection: {
        teamId: 1,
        ...ACCESS_PROJECTION,
        items: { $elemMatch: { id: runnerId } },
        runners: { $elemMatch: { id: runnerId } },
      },
      returnDocument: 'after',
    },
  )
  const runner = board?.runners?.[0]
  // An $elemMatch projection drops `items` when the runner's item was deleted.
  const [previous] = board?.items ?? []

  if (!board || !runner) return null
  const { createdBy, visibility, members } = board

  return { boardId, teamId, runner, access: { createdBy, visibility, members }, lease, previous }
}

function successData(output: unknown): string {
  const data = { output, ranAt: new Date().toISOString() }

  const parsed = jsonDataSchema.safeParse(data)

  if (!parsed.success) {
    throw new PanelExecError(
      'invalid_output',
      `runner output: ${parsed.error.issues[0]?.message ?? 'invalid'}`,
    )
  }

  return parsed.data
}

/** Keep the last good output next to the error, so the page can still show it. */
function failureData(previous: BoardItem | undefined, err: unknown): string {
  const error = {
    kind: err instanceof PanelExecError ? err.kind : 'internal',
    message: err instanceof PanelExecError ? err.message : 'Runner execution failed',
  }
  const ranAt = new Date().toISOString()
  const last = previous ? (JSON.parse(previous.dataJson) as { output?: unknown }) : {}
  const kept = jsonDataSchema.safeParse({ output: last.output, ranAt, error })

  return kept.success ? kept.data : JSON.stringify({ ranAt, error })
}

/** Replace the runner's item and release its lease in one write. */
async function writeItem({ boardId, teamId, runner, lease }: Claimed, dataJson: string) {
  const runnerId = runner.id
  const filter = {
    _id: boardId,
    teamId,
    deletedAt: { $exists: false },
    runners: { $elemMatch: { id: runnerId, runningUntil: lease } },
  }
  const release = { 'runners.$[runner].runningUntil': '' } as const
  const runnerFilter = { 'runner.id': runnerId }
  const written = await boards().updateOne(
    { ...filter, 'items.id': runnerId },
    {
      $set: { 'items.$[item].dataJson': dataJson },
      $inc: { 'items.$[item].version': 1 },
      $unset: release,
      $currentDate: { updatedAt: true },
    },
    { arrayFilters: [{ 'item.id': runnerId }, runnerFilter] },
  )

  if (written.matchedCount) return
  // Someone removed the item: put it back while the Board has room.
  const restored = await boards().updateOne(
    {
      ...filter,
      'items.id': { $ne: runnerId },
      [`items.${String(MAX_ITEMS - 1)}`]: { $exists: false },
    },
    {
      $push: { items: { id: runnerId, version: 1, dataJson } },
      $unset: release,
      $currentDate: { updatedAt: true },
    },
    { arrayFilters: [runnerFilter] },
  )

  if (restored.matchedCount) return
  const released = await boards().updateOne(
    filter,
    { $unset: release },
    { arrayFilters: [runnerFilter] },
  )

  // Unmatched: the runner or Board is gone, or the lease expired and another run holds it.
  logEvent(
    'warn',
    released.matchedCount ? 'board.runner.item_unwritable' : 'board.runner.lease_lost',
    {
      board_id: boardId.toHexString(),
      runner_id: runnerId,
    },
  )
}

/** Never throws for a script failure: that is written into the item. */
async function run(claimed: Claimed): Promise<void> {
  const { boardId, teamId, runner, access, previous } = claimed
  let dataJson: string

  try {
    const membership = await getTeamMembership(runner.authoredBy, teamId)

    const author = membership && { userId: runner.authoredBy, role: membership.role }

    // The script runs as its author: a team write role, as for a Dashboard panel, and
    // only while they may still edit the board it writes to.
    if (
      !author ||
      author.role === 'VIEWER' ||
      !canEditBoard(access, author, await creatorInTeam(teamId, access, author))
    ) {
      throw authorUnavailable(Boolean(membership))
    }
    // Without a `claim`, runScript always returns a result or throws.
    const result = await runScript({
      teamId,
      scriptId: runner.id,
      userId: runner.authoredBy,
      code: runner.code,
      params: { teamId, boardId: boardId.toHexString(), runnerId: runner.id },
      jobId: `board-runner-${runner.id}-${String(Date.now())}`,
      parse: (stdout) => successData(emittedJson(stdout)),
    })

    dataJson = result?.output ?? failureData(previous, null)
  } catch (err) {
    logError(
      'board.runner.exec_failed',
      err,
      {
        board_id: boardId.toHexString(),
        runner_id: runner.id,
        kind: err instanceof PanelExecError ? err.kind : 'internal',
      },
      err instanceof PanelExecError ? err.level : 'error',
    )
    dataJson = failureData(previous, err)
  }
  try {
    await writeItem(claimed, dataJson)
  } catch (err) {
    if (!isDocumentTooLarge(err)) throw err
    await reportNoRoom(claimed, previous)
  }
}

// Items share the Board's document, which MongoDB caps at 16 MB. It answers
// 17419 just over the cap and 10334 further over.
function isDocumentTooLarge(err: unknown): boolean {
  return err instanceof MongoServerError && (err.code === 10334 || err.code === 17419)
}

async function reportNoRoom(claimed: Claimed, previous: BoardItem | undefined): Promise<void> {
  const { boardId, teamId, runner, lease } = claimed
  const full = new PanelExecError('oversize', 'The Board has no room for this result')

  logError('board.runner.exec_failed', full, {
    board_id: boardId.toHexString(),
    runner_id: runner.id,
    kind: full.kind,
  })
  try {
    await writeItem(claimed, failureData(previous, full))
  } catch (err) {
    if (!isDocumentTooLarge(err)) throw err
    // No room even for the error: leave the item as it is and free the runner.
    await boards().updateOne(
      { _id: boardId, teamId, runners: { $elemMatch: { id: runner.id, runningUntil: lease } } },
      { $unset: { 'runners.$.runningUntil': '' } },
    )
  }
}

/** Start a run in the background. False when the runner is gone or already running. */
export async function startBoardRunner(
  boardId: ObjectId,
  teamId: string,
  runnerId: string,
): Promise<boolean> {
  const claimed = await claimRunner(boardId, teamId, runnerId)

  if (!claimed) return false
  void run(claimed).catch((err: unknown) => {
    logError('board.runner.write_failed', err, { runner_id: runnerId })
  })

  return true
}

/** Claiming advances `nextRunAt` atomically, so concurrent replicas never start
 *  the same due runner twice, and a missed slot runs once, late. */
export async function runDueBoardRunners(now = new Date()): Promise<number> {
  let started = 0

  for (const cadence of DASHBOARD_REFRESH_CADENCES) {
    while (started < MAX_RUNS_PER_SWEEP) {
      const board = await boards().findOneAndUpdate(
        {
          deletedAt: { $exists: false },
          runners: { $elemMatch: { cadence, nextRunAt: { $lte: now } } },
        },
        { $set: { 'runners.$.nextRunAt': nextScheduledRefresh(cadence, now) } },
        { projection: { teamId: 1, 'runners.$': 1 } },
      )
      const runner = board?.runners?.[0]

      if (!board || !runner) break
      started += 1
      // A run already in flight (a manual one) stands in for this slot.
      if (!(await startBoardRunner(board._id, board.teamId, runner.id))) {
        logEvent('info', 'board.runner.slot_skipped', { runner_id: runner.id, cadence })
      }
    }
  }
  if (started > 0) logEvent('info', 'board.runner.scheduled_swept', { started })

  return started
}
