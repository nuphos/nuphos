import { randomUUID } from 'node:crypto'

import { MongoServerError } from 'mongodb'

import { db } from '@/lib/db'
import { AppError } from '@/lib/errors'

/** Serialize installation changes across replicas, including a first bind with no bot row yet.
 * A crashed holder expires. Releasing by owner cannot unlock a later request. */
export async function withRegistration<T>(key: string, work: () => Promise<T>): Promise<T> {
  const locks = db().collection<{ _id: string; owner: string; until: Date }>(
    'telegram_registration_locks',
  )
  const owner = randomUUID()

  try {
    await locks.updateOne(
      { _id: key, until: { $lte: new Date() } },
      { $set: { owner, until: new Date(Date.now() + 120_000) } },
      { upsert: true },
    )
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000)
      throw new AppError(
        409,
        'telegram_registration_busy',
        'A bot connection is changing. Try again.',
      )
    throw error
  }
  try {
    return await work()
  } finally {
    await locks.deleteOne({ _id: key, owner })
  }
}
