import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { capabilities } from '@/lib/identity/encryption'
import { real } from '@/lib/test/doubles/file-transfer-service'
import { useModels } from '@/lib/test/doubles/models'
import { useStorage } from '@/lib/test/doubles/storage'
import * as teamEncryption from '@/lib/team-encryption'

const teamId = new ObjectId()
const groupId = new ObjectId()
let actualSize = 10
let deleted = false
let readyWrites = 0
let deleteFails = false
let releasedAt: Date | undefined
let signed = 0
let groups = 0
const team = spyOn(teamEncryption, 'teamCapabilities')

useModels({
  fileTransferGroups: () => ({
    findOne: async () => ({
      _id: groupId,
      teamId,
      userId: 'user',
      direction: 'upload',
      status: 'pending',
      ...(releasedAt ? { admission: { key: 'team:0', bytes: 10, releasedAt } } : {}),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
    }),
    // As MongoDB reports it: matched when the filter holds, whether or not the
    // status changed.
    updateOne: async (filter: Record<string, unknown>) =>
      filter['admission.releasedAt'] && releasedAt
        ? { matchedCount: 0, modifiedCount: 0 }
        : { matchedCount: 1, modifiedCount: 1 },
    insertOne: async () => {
      groups++

      return {}
    },
  }),
  fileTransferAdmissions: () => ({ updateOne: async () => ({ modifiedCount: 1 }) }),
  fileTransferItems: () => ({
    find: () => ({
      toArray: async () => [
        {
          _id: new ObjectId(),
          groupId,
          teamId,
          fileName: 'test.txt',
          declaredSize: 10,
          status: 'pending',
          bucket: 'test',
          region: 'test',
          objectKey: 'test',
        },
      ],
    }),
    updateOne: async (_filter: unknown, update: { $set: { status: string } }) => {
      if (update.$set.status === 'ready') readyWrites++

      return { modifiedCount: 1 }
    },
    insertMany: async () => ({}),
  }),
})
useStorage({
  getStorageProvider: () => ({
    id: 'test',
    bucket: 'test',
    region: 'test',
    presignUpload: async () => {
      signed++

      return { url: 'https://upload.test', expiresAt: new Date() }
    },
    headObject: async () => ({ size: actualSize, contentType: null }),
    deleteObject: async () => {
      if (deleteFails) throw new Error('delete unavailable')
      deleted = true
    },
  }),
})

beforeEach(() => {
  actualSize = 10
  deleted = false
  readyWrites = 0
  deleteFails = false
  releasedAt = undefined
  signed = 0
  groups = 0
  team.mockResolvedValue(capabilities())
})

afterAll(() => {
  team.mockRestore()
})

test('finalization accepts the declared size', async () => {
  const result = await real.finalizeTransfer({ teamId, userId: 'user' }, groupId.toHexString())

  expect(result.status).toBe('ready')
  expect(readyWrites).toBe(1)
  expect(deleted).toBe(false)
})

test('finalization deletes and rejects a mismatched object', async () => {
  actualSize = 11
  const result = await real.finalizeTransfer({ teamId, userId: 'user' }, groupId.toHexString())

  expect(result.status).toBe('failed')
  expect(result.files[0]?.downloadUrl).toBeUndefined()
  expect(readyWrites).toBe(0)
  expect(deleted).toBe(true)
})

test('a group whose slot was given back stays undelivered when its file lands later', async () => {
  releasedAt = new Date()
  const result = await real.finalizeTransfer({ teamId, userId: 'user' }, groupId.toHexString())

  expect(result.status).not.toBe('ready')
  expect(result.files[0]?.status).not.toBe('ready')
  expect(readyWrites).toBe(0)
})

test('failed deletion never marks a mismatched object ready', async () => {
  actualSize = 11
  deleteFails = true
  await expect(
    real.finalizeTransfer({ teamId, userId: 'user' }, groupId.toHexString()),
  ).rejects.toThrow('delete unavailable')
  expect(readyWrites).toBe(0)
})

test('group ids carry no timestamp or per-process prefix a neighbour could reveal', async () => {
  const create = async () =>
    new ObjectId(
      (
        await real.createTransfer({ teamId, userId: 'user' }, 'download', [
          { fileName: 'a.txt', size: 1 },
        ])
      ).groupId,
    )
  const [a, b] = [await create(), await create()]
  const hex = (id: ObjectId) => id.toHexString()

  // A default ObjectId shares its first 18 hex chars (timestamp + process value)
  // with every id minted in the same second by the same process.
  expect(hex(a).slice(0, 18)).not.toBe(hex(b).slice(0, 18))
})

test('an end-to-end encrypted team stores no file, whichever way it goes', async () => {
  for (const state of ['off', 'enabling', 'on'] as const) {
    team.mockResolvedValue(capabilities(state))
    for (const direction of ['upload', 'download'] as const) {
      const code = await real
        .createTransfer({ teamId, userId: 'user' }, direction, [{ fileName: 'a.txt', size: 1 }])
        .then(
          () => 'created',
          (error: { code: string }) => error.code,
        )

      expect(code).toBe(state === 'off' ? 'created' : 'team_end_to_end_encrypted')
    }
  }
  expect([signed, groups]).toEqual([2, 2])
})
