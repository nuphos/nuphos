import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useDb } from '@/lib/test/doubles/db'

import {
  artifactBoardId,
  editableArtifactBoard,
  updateArtifactBoard,
} from './board-artifact-source'

const calls: { op: string; args: unknown[] }[] = []
let found: Record<string, unknown> | null = null
let saved: Record<string, unknown>[] = []

const cursor = { sort: () => cursor, limit: () => cursor, toArray: () => Promise.resolve(saved) }
const collection = {
  find: (...args: unknown[]) => {
    calls.push({ op: 'find', args })

    return cursor
  },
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
const editor = { userId: 'u-editor', role: 'EDITOR' as const }
const viewer = { userId: 'u-viewer', role: 'VIEWER' as const }

describe('a Board saved from an artifact', () => {
  test('saving again puts only the new page on that Board', async () => {
    calls.length = 0
    const id = new ObjectId()

    found = { _id: id }
    const updated: unknown = await updateArtifactBoard('t1', id, '<p>v2</p>')

    expect(updated).toBe(found)
    expect(calls).toEqual([
      {
        op: 'findOneAndUpdate',
        args: [
          { _id: id, teamId: 't1', deletedAt: { $exists: false } },
          { $set: { html: '<p>v2</p>' }, $currentDate: { updatedAt: true } },
          { returnDocument: 'after' },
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

  test('a saver gets back the newest Board saved from it that they may edit', async () => {
    const id = new ObjectId()
    const own = new ObjectId()
    const grants = ['u-viewer', 'u-editor'].map((userId) => ({ userId, access: 'edit' }))

    saved = [{ _id: id }]
    expect(await editableArtifactBoard('t1', source, editor)).toBe(id)
    expect(await editableArtifactBoard('t1', source, viewer)).toBeNull()

    saved = [{ _id: id, visibility: 'private', createdBy: 'u-other' }]
    expect(await editableArtifactBoard('t1', source, editor)).toBeNull()

    // An edit grant is capped at the team role.
    saved = [{ _id: id, visibility: 'members', createdBy: 'u-other', members: grants }]
    expect(await editableArtifactBoard('t1', source, editor)).toBe(id)
    expect(await editableArtifactBoard('t1', source, viewer)).toBeNull()

    // Someone else's Board saved later does not hide the saver's own.
    saved = [
      { _id: id, visibility: 'private', createdBy: 'u-other' },
      { _id: own, visibility: 'private', createdBy: 'u-viewer' },
    ]
    expect(await editableArtifactBoard('t1', source, viewer)).toBe(own)

    saved = []
    expect(await editableArtifactBoard('t1', source, editor)).toBeNull()
  })

  test('with a member, the agent finds only a Board that member could read', async () => {
    calls.length = 0
    found = null
    expect(await artifactBoardId('t1', source, 'u-viewer')).toBeNull()
    expect(calls[0]?.args[0]).toEqual({
      ...live,
      $or: [
        { visibility: { $nin: ['private', 'members'] } },
        { createdBy: 'u-viewer' },
        { visibility: 'members', 'members.userId': 'u-viewer' },
      ],
    })
  })
})
