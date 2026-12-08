import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useDb } from '@/lib/test/doubles/db'

import { listTransferGroups } from './service'

import type * as dbActual from '@/lib/db'

type Doc = Record<string, unknown>

const same = (a: unknown, b: unknown) =>
  a instanceof ObjectId && b instanceof ObjectId ? a.equals(b) : a === b
const matches = (doc: Doc, filter: Doc) =>
  Object.entries(filter).every(([key, value]) => (key === 'groupId' ? true : same(doc[key], value)))

const teamId = new ObjectId()
let groups: Doc[] = []

useDb({
  db: (() => ({
    collection: (name: string) => ({
      find: (filter: Doc) => {
        const rows =
          name === 'file_transfer_groups'
            ? groups.filter((g) => matches(g, filter))
            : groups.map((g) => ({
                _id: new ObjectId(),
                groupId: g._id,
                fileName: 'a.txt',
                relPath: 'a.txt',
                status: 'ready',
                size: 1,
              }))
        const chain = { sort: () => chain, limit: () => chain, toArray: async () => rows }

        return chain
      },
    }),
  })) as unknown as typeof dbActual.db,
})

const group = (userId: string, sessionId: string): Doc => ({
  _id: new ObjectId(),
  teamId,
  userId,
  sessionId,
  direction: 'download',
  status: 'ready',
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 60000),
})

beforeEach(() => {
  groups = [group('owner', 'conv-1'), group('approver', 'conv-1'), group('owner', 'conv-2')]
})

test('a conversation lists its groups whoever pushed them, and no other conversation', async () => {
  const list = await listTransferGroups(
    { teamId, userId: 'member', sessionId: 'conv-1' },
    'download',
  )

  expect(list.map((g) => g.groupId).sort((a, b) => a.localeCompare(b))).toEqual(
    [groups[0]!, groups[1]!]
      .map((g) => (g._id as ObjectId).toHexString())
      .sort((a, b) => a.localeCompare(b)),
  )
})

test("without a conversation the list is the caller's own", async () => {
  const list = await listTransferGroups({ teamId, userId: 'owner' }, 'download')

  expect(list).toHaveLength(2)
})
