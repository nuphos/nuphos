import { MAX_ITEMS } from '@/lib/agent/board-item-schema'
import { boards } from '@/models/boards'

import { ACCESS_PROJECTION } from './visibility'

import type { BoardItem } from '@/models/boards'
import type { ObjectId } from 'mongodb'

/** One board of the team the caller was verified for. Every query here is scoped by both. */
export type BoardRef = { teamId: string; boardId: ObjectId }

/** The board while it is not deleted. */
export function liveBoard({ teamId, boardId }: BoardRef) {
  return { _id: boardId, teamId, deletedAt: { $exists: false } }
}

/** The whole board, with its page and its items. */
export function findBoard(ref: BoardRef) {
  return boards().findOne(liveBoard(ref))
}

/** Only what the access rules read, for a check that a write follows. */
export function findBoardAccess(ref: BoardRef) {
  return boards().findOne(liveBoard(ref), { projection: ACCESS_PROJECTION })
}

/** Adds the item. False when the board is full or gone. */
export async function addBoardItem(ref: BoardRef, item: BoardItem) {
  const result = await boards().updateOne(
    { ...liveBoard(ref), [`items.${String(MAX_ITEMS - 1)}`]: { $exists: false } },
    { $push: { items: item }, $currentDate: { updatedAt: true } },
  )

  return result.matchedCount > 0
}

/** Replaces the item that is still at `version`. False when it changed or is gone. */
export async function replaceBoardItem(ref: BoardRef, item: BoardItem, version: number) {
  const result = await boards().updateOne(
    { ...liveBoard(ref), items: { $elemMatch: { id: item.id, version } } },
    { $set: { 'items.$': item }, $currentDate: { updatedAt: true } },
  )

  return result.matchedCount > 0
}

/** Removes the item that is still at `version`. False when it changed or is gone. */
export async function removeBoardItem(ref: BoardRef, id: string, version: number) {
  const result = await boards().updateOne(
    { ...liveBoard(ref), items: { $elemMatch: { id, version } } },
    { $pull: { items: { id, version } }, $currentDate: { updatedAt: true } },
  )

  return result.matchedCount > 0
}
