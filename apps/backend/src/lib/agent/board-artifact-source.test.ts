import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useDb } from '@/lib/test/doubles/db'

import { artifactBoardId, updateArtifactBoard } from './board-artifact-source'

const calls: { op: string; args: unknown[] }[] = []
let found: { _id: ObjectId } | null = null

const collection = {
  findOne: (...args: unknown[]) => {
    calls.push({ op: 'findOne', args })

    return Promise.resolve(found)
  },
  findOneAndUpdate: (...args: unknown[]) => {
    calls.push({ op: 'findOneAndUpdate', args })

    return Promise.resolve(found)
  },
}

useDb({ db: () => ({ collection: () => collection }) })

const source = { sessionId: 's1', artifactId: 'tracker' }
const live = {
  teamId: 't1',
  source: { $exists: true },
  'source.sessionId': 's1',
  'source.artifactId': 'tracker',
  deletedAt: { $exists: false },
}

describe('a Board saved from an artifact', () => {
  test('saving again puts only the new page on the live Board of the same team and chat', async () => {
    calls.length = 0
    found = { _id: new ObjectId() }

    const updated: unknown = await updateArtifactBoard('t1', source, '<p>v2</p>')

    expect(updated).toBe(found)
    expect(calls).toEqual([
      {
        op: 'findOneAndUpdate',
        args: [
          live,
          { $set: { html: '<p>v2</p>' }, $currentDate: { updatedAt: true } },
          { returnDocument: 'after', sort: { updatedAt: -1 } },
        ],
      },
    ])
  })

  test('the agent finds the Board id, or null before the first save', async () => {
    calls.length = 0
    const id = new ObjectId()

    found = { _id: id }
    expect(await artifactBoardId('t1', source)).toBe(id.toHexString())
    found = null
    expect(await artifactBoardId('t1', source)).toBeNull()
    expect(calls.map((call) => call.args[0])).toEqual([live, live])
  })
})
