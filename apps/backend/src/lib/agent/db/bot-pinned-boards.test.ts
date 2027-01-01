import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import {
  forgetDeletedPins,
  MAX_PINNED_BOARDS,
  pinnedBoards,
  setBotPinnedBoard,
  teamBot,
} from './bot-pinned-boards'
import { agentConversations } from './shared'

type BoardRow = {
  _id: ObjectId
  teamId: string
  title: string
  deletedAt?: Date
  visibility?: 'private' | 'team' | 'members'
  createdBy?: string
  members?: { userId: string; access: 'view' | 'edit' }[]
}

let memory = portabilityDb()
let boardRows: BoardRow[] = []

// The in-memory store compares ObjectIds by reference, so Boards get a stand-in that matches
// `_id: { $in }` by value, as MongoDB does.
const boardsCollection = {
  find: (filter: { _id: { $in: ObjectId[] }; teamId: string }) => ({
    toArray: () =>
      Promise.resolve(
        boardRows.filter(
          (row) =>
            row.teamId === filter.teamId &&
            !row.deletedAt &&
            filter._id.$in.some((id) => id.equals(row._id)),
        ),
      ),
  }),
}

useDb({
  db: () => ({
    collection: (name: string) => (name === 'boards' ? boardsCollection : memory.collection(name)),
  }),
})

const board = (title: string, extra: Partial<BoardRow> = {}) => {
  const row = { _id: new ObjectId(), teamId: 'team', title, ...extra }

  boardRows.push(row)

  return row._id.toHexString()
}

const pins = async () => (await agentConversations().findOne({ sessionId: 'bot' }))?.pinnedBoardIds

beforeEach(async () => {
  memory = portabilityDb()
  boardRows = []
  for (const [sessionId, extra] of [
    ['bot', { avatar: '07-ada' }],
    ['task', {}],
  ] as const)
    await agentConversations().insertOne({
      _id: sessionId as never,
      sessionId,
      userId: 'owner',
      teamId: 'team',
      title: sessionId,
      firstMessage: '',
      messageCount: 0,
      createdAt: new Date(),
      lastActiveAt: new Date(),
      ...extra,
    })
})

test('lists the live Boards of the team in the order pinned', async () => {
  const plan = board('Plan')
  const gone = board('Gone', { deletedAt: new Date() })
  const foreign = board('Theirs', { teamId: 'other' })
  const notes = board('Notes')

  expect(await pinnedBoards('team', [notes, gone, 'not-an-id', foreign, plan])).toEqual([
    { id: notes, title: 'Notes' },
    { id: plan, title: 'Plan' },
  ])
  expect(await pinnedBoards('team', [])).toEqual([])
})

test('a viewer gets only the pinned Boards they can read', async () => {
  const team = board('Team')
  const mine = board('Mine', { visibility: 'private', createdBy: 'me' })
  const theirs = board('Theirs', { visibility: 'private', createdBy: 'owner' })
  const shared = board('Shared', {
    visibility: 'members',
    createdBy: 'owner',
    members: [{ userId: 'me', access: 'view' }],
  })
  const closed = board('Closed', {
    visibility: 'members',
    createdBy: 'owner',
    members: [{ userId: 'someone-else', access: 'edit' }],
  })
  const ids = [theirs, team, closed, mine, shared]

  expect(await pinnedBoards('team', ids, { userId: 'me', role: 'VIEWER' })).toEqual([
    { id: team, title: 'Team' },
    { id: mine, title: 'Mine' },
    { id: shared, title: 'Shared' },
  ])
  expect(await pinnedBoards('team', ids, { userId: 'owner', role: 'EDITOR' })).toEqual([
    { id: theirs, title: 'Theirs' },
    { id: team, title: 'Team' },
    { id: closed, title: 'Closed' },
    { id: shared, title: 'Shared' },
  ])
  // Without a viewer it only answers which pins are still live, as forgetting deleted pins needs.
  expect(await pinnedBoards('team', ids)).toHaveLength(5)
})

test('only the owner pins a Board to their Bot, once, and unpins it', async () => {
  const plan = board('Plan')
  const notes = board('Notes')

  expect(await setBotPinnedBoard('bot', 'owner', 'team', plan, true)).toBe(true)
  expect(await setBotPinnedBoard('bot', 'owner', 'team', notes, true)).toBe(true)
  expect(await setBotPinnedBoard('bot', 'owner', 'team', plan, true)).toBe(true)
  expect(await pins()).toEqual([plan, notes])

  expect(await setBotPinnedBoard('bot', 'someone-else', 'team', plan, false)).toBe(false)
  expect(await setBotPinnedBoard('bot', 'owner', 'other-team', plan, false)).toBe(false)
  expect(await setBotPinnedBoard('task', 'owner', 'team', plan, true)).toBe(false)
  expect(await pins()).toEqual([plan, notes])

  expect(await setBotPinnedBoard('bot', 'owner', 'team', plan, false)).toBe(true)
  expect(await pins()).toEqual([notes])
})

test('a Bot pins at most a fixed number of Boards', async () => {
  const ids = Array.from({ length: MAX_PINNED_BOARDS }, () => new ObjectId().toHexString())

  await agentConversations().updateOne({ sessionId: 'bot' }, { $set: { pinnedBoardIds: ids } })

  expect(await setBotPinnedBoard('bot', 'owner', 'team', new ObjectId().toHexString(), true)).toBe(
    false,
  )
  // Pinning one it already lists is no change, so it still succeeds.
  expect(await setBotPinnedBoard('bot', 'owner', 'team', ids[0]!, true)).toBe(true)
  expect(await pins()).toHaveLength(MAX_PINNED_BOARDS)
})

test('an archived Bot keeps its pins, unread and unchanged', async () => {
  const plan = board('Plan')
  const notes = board('Notes')

  expect(await setBotPinnedBoard('bot', 'owner', 'team', plan, true)).toBe(true)
  expect((await teamBot('bot', 'team'))?.pinnedBoardIds).toEqual([plan])
  await agentConversations().updateOne({ sessionId: 'bot' }, { $set: { archivedAt: new Date() } })

  expect(await teamBot('bot', 'team')).toBeNull()
  expect(await setBotPinnedBoard('bot', 'owner', 'team', notes, true)).toBe(false)
  expect(await setBotPinnedBoard('bot', 'owner', 'team', plan, false)).toBe(false)
  expect(await pins()).toEqual([plan])
})

test('a deleted Board does not keep one of the places', async () => {
  const ids = Array.from({ length: MAX_PINNED_BOARDS }, (_, index) =>
    board(`Board ${String(index)}`),
  )
  const next = board('Next')

  await agentConversations().updateOne({ sessionId: 'bot' }, { $set: { pinnedBoardIds: ids } })
  boardRows.find((row) => row._id.toHexString() === ids[3])!.deletedAt = new Date()

  expect(await setBotPinnedBoard('bot', 'owner', 'team', next, true)).toBe(false)
  await forgetDeletedPins('bot', 'team', ids)
  expect(await setBotPinnedBoard('bot', 'owner', 'team', next, true)).toBe(true)
  expect(await pins()).toEqual([...ids.filter((id) => id !== ids[3]), next])
})
