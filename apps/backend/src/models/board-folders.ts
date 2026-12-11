import { db } from '@/lib/db'

import type { ObjectId } from 'mongodb'

export type BoardFolder = {
  _id: ObjectId
  teamId: string
  name: string
  normalizedName: string
  active: boolean
  placementRevision?: number
  /** Team-shared place among the top-level folders and boards. Absent on folders never moved. */
  position?: number
  createdAt: Date
  updatedAt: Date
  deletedAt?: Date
}

export const boardFolders = () => db().collection<BoardFolder>('board_folders')

export async function ensureBoardFolderIndexes() {
  await boardFolders().createIndex(
    { teamId: 1, normalizedName: 1 },
    { unique: true, partialFilterExpression: { active: true } },
  )
  await boardFolders().createIndex({ deletedAt: 1 }, { expireAfterSeconds: 3600 })
}
