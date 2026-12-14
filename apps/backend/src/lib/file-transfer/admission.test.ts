import { beforeEach, expect, test } from 'bun:test'
import { MongoServerError } from 'mongodb'

import { admitFileTransfer, refundFileTransfer, TRANSFER_BYTES_PER_HOUR } from './admission'

import { useModels } from '@/lib/test/doubles/models'

// `count` is the field pods from before the limit was removed still gate on.
const buckets = new Map<string, { count?: number; bytes: number }>()
let insertRace = false
let unavailable = false

useModels({
  fileTransferAdmissions: () => ({
    updateOne: async (
      filter: { _id: string; count?: { $lt: number }; bytes: { $lte?: number; $gte?: number } },
      update: { $setOnInsert?: { count?: number }; $inc?: { bytes: number; count?: number } },
    ) => {
      if (unavailable) throw new Error('storage unavailable')
      if (update.$setOnInsert) {
        if (!buckets.has(filter._id))
          buckets.set(filter._id, { count: update.$setOnInsert.count, bytes: 0 })
        if (insertRace) throw new MongoServerError({ code: 11000, message: 'duplicate' })

        return { modifiedCount: 0 }
      }
      if (!update.$inc) throw new Error('invalid reservation')
      const state = buckets.get(filter._id)

      if (!state) return { modifiedCount: 0 }
      if (filter.count && (state.count ?? 0) >= filter.count.$lt) return { modifiedCount: 0 }
      if (update.$inc.bytes < 0) {
        if (state.bytes < filter.bytes.$gte!) return { modifiedCount: 0 }
      } else if (state.bytes > filter.bytes.$lte!) return { modifiedCount: 0 }
      state.bytes += update.$inc.bytes
      if (update.$inc.count) state.count = (state.count ?? 0) + update.$inc.count

      return { modifiedCount: 1 }
    },
  }),
})

beforeEach(() => {
  buckets.clear()
  insertRace = false
  unavailable = false
})

test('any number of transfers in one hour are admitted while the volume fits', async () => {
  const results = await Promise.allSettled(
    Array.from({ length: 100 }, () => admitFileTransfer('team', 1, 0)),
  )

  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(100)
  expect(buckets.get('team:0')?.bytes).toBe(100)
  // Pods from before the limit was removed refuse once `count` reaches 60, so new
  // documents keep it at 0 and nothing here increments it.
  expect(buckets.get('team:0')?.count).toBe(0)
})

test('the hourly volume is shared by a team, not by other teams or the next hour', async () => {
  await admitFileTransfer('team', TRANSFER_BYTES_PER_HOUR, 0)
  await expect(admitFileTransfer('team', 1, 0)).rejects.toMatchObject({ status: 429 })
  await expect(admitFileTransfer('other-team', 1, 0)).resolves.toEqual({
    key: 'other-team:0',
    bytes: 1,
  })
  await expect(admitFileTransfer('team', 1, 3600000)).resolves.toEqual({ key: 'team:1', bytes: 1 })
})

test('concurrent reservations stop at the hourly volume', async () => {
  const size = TRANSFER_BYTES_PER_HOUR / 10
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () => admitFileTransfer('team', size, 0)),
  )

  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(10)
})

test('reserves bytes before URLs can be issued and leaves rejected reservations unchanged', async () => {
  await admitFileTransfer('team', TRANSFER_BYTES_PER_HOUR, 0)
  await expect(admitFileTransfer('team', 1, 0)).rejects.toMatchObject({ status: 429 })
  expect(buckets.get('team:0')).toEqual({ count: 0, bytes: TRANSFER_BYTES_PER_HOUR })
})

test('handles an upsert race but fails closed on storage failure', async () => {
  insertRace = true
  await expect(admitFileTransfer('team', 1, 0)).resolves.toEqual({ key: 'team:0', bytes: 1 })
  unavailable = true
  await expect(admitFileTransfer('team', 1, 0)).rejects.toThrow('storage unavailable')
})

test('the volume limit error says when the hour resets', async () => {
  await admitFileTransfer('team', TRANSFER_BYTES_PER_HOUR, 30 * 60_000)
  const error = await admitFileTransfer('team', 1, 30 * 60_000).catch((e: unknown) => e)

  expect(error).toMatchObject({
    status: 429,
    code: 'file_transfer_rate_limited',
    details: { retryAfter: '1970-01-01T01:00:00.000Z' },
  })
  expect((error as Error).message).toContain('01:00 UTC')
})

test('a refund gives back the bytes of one transfer, never below zero', async () => {
  const admitted = await admitFileTransfer('team', 10, 0)

  await admitFileTransfer('team', 5, 0)
  await refundFileTransfer(admitted)
  expect(buckets.get('team:0')?.bytes).toBe(5)
  await refundFileTransfer(admitted)
  expect(buckets.get('team:0')?.bytes).toBe(5)
})

test('a refund works on a counter without `count` and frees volume at the limit', async () => {
  buckets.set('team:0', { bytes: TRANSFER_BYTES_PER_HOUR })
  await expect(admitFileTransfer('team', 1, 0)).rejects.toMatchObject({ status: 429 })
  await refundFileTransfer({ key: 'team:0', bytes: 10 })
  expect(buckets.get('team:0')).toEqual({ bytes: TRANSFER_BYTES_PER_HOUR - 10 })
  await expect(admitFileTransfer('team', 1, 0)).resolves.toEqual({ key: 'team:0', bytes: 1 })
})
