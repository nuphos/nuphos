import { expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { createTodoTools, pendingLine } from './todos'

const now = new Date('2026-11-24T12:00:00.000Z')
const hoursAgo = (n: number) => new Date(now.getTime() - n * 3_600_000)
const none = { count: 0 }
const note = (title: string, hours: number) => ({
  _id: new ObjectId(),
  title,
  createdAt: hoursAgo(hours),
})

test('names each kind with its count and its oldest wait, then each note with its id', () => {
  const ship = note('Ship the draft', 4)

  expect(pendingLine({ count: 2, oldest: hoursAgo(26) }, [ship], 1, now)).toBe(
    `Pending: inbox 2 (oldest 26h), todos 1 (oldest 4h).\n- ${ship._id.toHexString()} (4h): Ship the draft`,
  )
})

test('leaves out a kind with nothing open, and the block when neither has', () => {
  const a = note('a', 3)
  const b = note('b', 0.5)

  expect(pendingLine(none, [a, b], 2, now)).toBe(
    `Pending: todos 2 (oldest 3h).\n- ${a._id.toHexString()} (3h): a\n- ${b._id.toHexString()} (<1h): b`,
  )
  expect(pendingLine(none, [], 0, now)).toBeNull()
})

test('a wait under an hour reads as <1h', () => {
  expect(pendingLine({ count: 1, oldest: hoursAgo(0.5) }, [], 0, now)).toBe(
    'Pending: inbox 1 (oldest <1h).',
  )
})

test('notes past the ones shown are counted, not listed', () => {
  const first = note('first', 9)

  expect(pendingLine(none, [first], 12, now)).toBe(
    `Pending: todos 12 (oldest 9h).\n- ${first._id.toHexString()} (9h): first\n… and 11 more in todos list.`,
  )
})

test('a title spread over several lines stays on its own line', () => {
  const multi = note('fix\n  the  draft', 2)

  expect(pendingLine(none, [multi], 1, now)).toBe(
    `Pending: todos 1 (oldest 2h).\n- ${multi._id.toHexString()} (2h): fix the draft`,
  )
})

test('a conversation outside a team gets no to-do tool', () => {
  expect(createTodoTools('u', 's', null)).toEqual({})
  expect(Object.keys(createTodoTools('u', 's', 't'))).toEqual(['todos'])
})
