import { db } from '@/lib/db'

/**
 * One document per team for its top-level Board order. A move increments it
 * inside its transaction, so two moves at the top level cannot both commit
 * against the same snapshot. Folder scopes lock their folder document instead.
 */
export type BoardOrderLock = {
  _id: string
  revision: number
}

export const boardOrderLocks = () => db().collection<BoardOrderLock>('board_order_locks')
