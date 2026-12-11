import { MongoServerError, ObjectId } from 'mongodb'
import { z } from 'zod'

import { withTransaction } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { boardFolders } from '@/models/board-folders'
import { boardOrderLocks } from '@/models/board-order-locks'
import { boards } from '@/models/boards'

import { lockBoardFolder } from './board-folder-placement'
import { placeBefore } from './board-order-placement'

import type { OrderEntry, Placement } from './board-order-placement'
import type { ClientSession } from 'mongodb'

/** A 24-hex id of a board or folder in the same scope, or null for the end of the list. */
export const anchorSchema = z
  .string()
  .regex(/^[0-9a-f]{24}$/iu)
  .toLowerCase()
  .nullable()

/** The top level of a team's Boards sidebar (`folderId: null`) or the inside of one folder. */
export type OrderScope = { teamId: string; folderId: string | null }

/** Writes the moved entry; false when it is gone or no longer in the scope it was placed in. */
export type ApplyPosition = (position: number, session: ClientSession) => Promise<boolean>

export function staleOrder() {
  return new AppError(
    409,
    'board_order_stale',
    'The list changed while you were moving this. Reload the order and try again.',
  )
}

/** Matches boards in the scope; legacy boards have no `folderId` and read as top level. */
export function boardsInScope({ teamId, folderId }: OrderScope) {
  return {
    teamId,
    folderId: folderId ?? { $in: [null] },
    deletedAt: { $exists: false },
  }
}

async function lockScope({ teamId, folderId }: OrderScope, session: ClientSession) {
  if (folderId) {
    await lockBoardFolder(teamId, new ObjectId(folderId), session)

    return
  }
  const _id = teamId

  try {
    // Created outside the transaction: concurrent first upserts would otherwise abort it.
    await boardOrderLocks().updateOne({ _id }, { $setOnInsert: { revision: 0 } }, { upsert: true })
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11_000)) throw error
  }
  await boardOrderLocks().updateOne({ _id }, { $inc: { revision: 1 } }, { session })
}

async function loadScope(scope: OrderScope, session: ClientSession): Promise<OrderEntry[]> {
  const rows = await boards()
    .find(boardsInScope(scope), { session, projection: { title: 1, position: 1 } })
    .toArray()
  const entries: OrderEntry[] = rows.map(({ _id, title, position }) => ({
    id: _id.toHexString(),
    kind: 'board',
    label: title,
    ...(typeof position === 'number' ? { position } : {}),
  }))

  if (scope.folderId) return entries
  const folders = await boardFolders()
    .find({ teamId: scope.teamId, active: true }, { session, projection: { name: 1, position: 1 } })
    .toArray()

  return [
    ...folders.map(({ _id, name, position }): OrderEntry => ({
      id: _id.toHexString(),
      kind: 'folder',
      label: name,
      ...(typeof position === 'number' ? { position } : {}),
    })),
    ...entries,
  ]
}

async function writeAssigned(
  { teamId }: OrderScope,
  assign: Placement['assign'],
  session: ClientSession,
) {
  const update = (kind: OrderEntry['kind']) =>
    assign
      .filter((entry) => entry.kind === kind)
      .map(({ id, position }) => ({
        updateOne: { filter: { _id: new ObjectId(id), teamId }, update: { $set: { position } } },
      }))
  const boardWrites = update('board')
  const folderWrites = update('folder')

  if (boardWrites.length) await boards().bulkWrite(boardWrites, { session, ordered: false })
  if (folderWrites.length) {
    await boardFolders().bulkWrite(folderWrites, { session, ordered: false })
  }
}

/**
 * Places one entry before `beforeId` in `scope` (at the end when null), in one
 * transaction that also locks the scope. Concurrent moves in the same scope
 * run one after the other, and each writes only the entry it moves, so one
 * person's drag never overwrites another's.
 */
export async function moveInOrder(
  scope: OrderScope,
  movingId: string,
  beforeId: string | null,
  apply: ApplyPosition,
): Promise<number> {
  if (beforeId === movingId) {
    throw new AppError(400, 'board_order_invalid', 'An entry cannot be placed before itself')
  }
  let placed = 0

  await withTransaction(async (session) => {
    await lockScope(scope, session)
    const placement = placeBefore(await loadScope(scope, session), movingId, beforeId)

    if (!placement) throw staleOrder()
    await writeAssigned(scope, placement.assign, session)
    if (!(await apply(placement.position, session))) throw staleOrder()
    placed = placement.position
  })

  return placed
}
