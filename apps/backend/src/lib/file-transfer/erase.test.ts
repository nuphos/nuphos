// Turning on encryption deletes a team's stored files while the request waits.
import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { eraseTransfers } from './erase'

import { useModels } from '@/lib/test/doubles/models'
import { useStorage } from '@/lib/test/doubles/storage'

const FILES = 200
const TEAM = new ObjectId().toHexString()

let stored: Set<string>
let records: string[]
let running: number
let most: number
let broken: string | undefined

beforeEach(() => {
  stored = new Set(Array.from({ length: FILES }, (_, n) => `file-${n}`))
  records = ['items', 'groups']
  running = 0
  most = 0
  broken = undefined
})

const collection = (name: string, rows: () => unknown[]) => () => ({
  find: () => ({
    toArray: async () => rows(),
    async *[Symbol.asyncIterator]() {
      yield* rows()
    },
  }),
  deleteMany: async () => {
    records = records.filter((kept) => kept !== name)
  },
})

useModels({
  fileTransferGroups: collection('groups', () => [{ _id: new ObjectId() }]),
  fileTransferItems: collection('items', () =>
    Array.from({ length: FILES }, (_, n) => ({
      bucket: 'files',
      region: 'test',
      objectKey: `file-${n}`,
    })),
  ),
})
useStorage({
  getStorageProvider: () => ({
    deleteObject: async ({ key }: { key: string }) => {
      most = Math.max(most, ++running)
      await Bun.sleep(1)
      running--
      if (key === broken) throw new Error('storage is down')
      stored.delete(key)
    },
  }),
})

test('a team with many files has several deleted at a time, and all of them', async () => {
  await eraseTransfers(TEAM)

  expect(stored.size).toBe(0)
  expect(records).toEqual([])
  expect(most).toBe(32)
})

test('a file that could not be deleted keeps the records, and a second call finishes', async () => {
  broken = 'file-40'
  await expect(eraseTransfers(TEAM)).rejects.toThrow('storage is down')
  expect(records).toEqual(['items', 'groups'])

  broken = undefined
  await eraseTransfers(TEAM)
  expect(stored.size).toBe(0)
  expect(records).toEqual([])
})
