import { db } from '@/lib/db'

import type { ObjectId } from 'mongodb'

export type BoardItem = {
  id: string
  version: number
  /** Opaque JSON keeps user keys independent of BSON document semantics. */
  dataJson: string
}

export type Board = {
  _id: ObjectId
  teamId: string
  title: string
  html: string
  botId: string | null
  folderId?: string | null
  items: BoardItem[]
  createdAt: Date
  updatedAt: Date
  deletedAt?: Date
}

export const boards = () => db().collection<Board>('boards')

export async function ensureBoardIndexes() {
  await boards().createIndex({ teamId: 1, updatedAt: -1 })
  await boards().createIndex({ teamId: 1, folderId: 1 })
  // Keep the owning team available to change streams when notifying readers of deletion.
  await boards().createIndex({ deletedAt: 1 }, { expireAfterSeconds: 3600 })
}
