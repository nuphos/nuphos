import { boards } from '@/models/boards'

import { portableSchemas } from './format'

import type { createMigrationArchive } from './archive'
import type { MigrationIds } from './remap'
import type { Exclusion } from './report'
import type { ClientSession } from 'mongodb'

const live = (teamId: string) => ({ teamId, deletedAt: { $exists: false } })

/**
 * The team's Boards by id, and their runners as `boardId/runnerId`. A private or
 * member-shared Board is not the team's, so it stays.
 */
export async function exportedBoards(
  teamId: string,
  session: ClientSession,
  exclusions: Exclusion[],
) {
  const ids = new Set<string>()
  const runners = new Set<string>()

  for await (const row of boards().find(live(teamId), {
    session,
    projection: { visibility: 1, 'runners.id': 1 },
  })) {
    if (row.visibility === 'members')
      exclusions.push({
        category: 'shared-board',
        sourceId: row._id.toHexString(),
        reason: 'A Board shared with named members is not migrated',
        nextAction: 'Share it with the team before exporting, or copy it separately',
      })
    else if (row.visibility !== 'private') {
      ids.add(row._id.toHexString())
      for (const runner of row.runners ?? []) runners.add(`${row._id.toHexString()}/${runner.id}`)
    }
  }

  return { ids, runners }
}

export async function writeBoards(
  archive: ReturnType<typeof createMigrationArchive>,
  teamId: string,
  session: ClientSession,
  exported: ReadonlySet<string>,
  exclusions: Exclusion[],
) {
  const part = archive.part('work/boards.ndjson')

  for await (const row of boards().find(live(teamId), {
    session,
    projection: { items: 0, runners: 0 },
  }))
    if (exported.has(row._id.toHexString())) part.write(portableSchemas.board.parse(row))
  part.end()
  const rows = archive.part('work/board-rows.ndjson')

  for await (const row of boards().find(live(teamId), {
    session,
    projection: { items: 1, runners: 1 },
  })) {
    const boardId = row._id.toHexString()

    if (!exported.has(boardId)) continue
    for (const item of row.items)
      rows.write({ kind: 'item', ...portableSchemas.boardItem.parse({ ...item, boardId }) })
    for (const runner of row.runners ?? [])
      rows.write({ kind: 'runner', ...portableSchemas.boardRunner.parse({ ...runner, boardId }) })
    if (row.runners?.length)
      exclusions.push({
        category: 'board-runners',
        sourceId: boardId,
        reason: 'Board runners arrive without a schedule or credential access',
        nextAction: 'Save each runner again on the destination and set its schedule',
      })
  }
  rows.end()
}

/** What one record adds to its Board. A runner arrives without a schedule. */
export function boardRow(row: Record<string, unknown>, ids: MigrationIds) {
  if (row.kind === 'item')
    return {
      items: {
        id: row.id as string,
        version: row.version as number,
        dataJson: row.dataJson as string,
      },
    }

  return {
    runners: {
      id: row.id as string,
      code: row.code as string,
      cadence: null,
      // Never a real member, the importer included: saving it again is what lets it run.
      authoredBy: ids.user(`runner:${row.authoredBy as string}`),
      createdAt: new Date(row.createdAt as string),
      updatedAt: new Date(row.updatedAt as string),
    },
  }
}
