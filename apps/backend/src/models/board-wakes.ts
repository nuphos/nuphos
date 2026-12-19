import { db } from '@/lib/db'

export type BoardWakeStatus = 'queued' | 'delivered' | 'failed'

export type BoardWake = {
  _id: string
  teamId: string
  boardId: string
  actorId: string
  botId: string
  action: string
  itemIds: string[]
  status: BoardWakeStatus
  createdAt: Date
  updatedAt: Date
}

export const boardWakes = () => db().collection<BoardWake>('board_wakes')

export async function ensureBoardWakeIndexes() {
  await boardWakes().createIndex({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 })
}
