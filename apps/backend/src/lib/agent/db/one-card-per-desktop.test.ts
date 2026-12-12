import { expect, test } from 'bun:test'

import { oneCardPerDesktop } from './one-card-per-desktop'

import type { InputRequest } from './pending-decision'

const card = (id: string, minute: number, display = 0, device = 'mac'): InputRequest => ({
  id,
  category: 'computer',
  question: 'Sign in',
  status: 'open',
  askedAt: new Date(2026, 11, 5, 0, minute),
  desktop: { deviceId: device, display, title: 'Mac' },
})
const ask = (id: string): InputRequest => ({
  id,
  category: 'preference',
  question: 'Which?',
  status: 'open',
  askedAt: new Date(2026, 11, 5, 0, 30),
})

test('only the oldest card of a screen is listed, across Tasks', () => {
  const rows = [
    { sessionId: 'a', inputRequests: [card('late', 5)] },
    { sessionId: 'b', inputRequests: [card('first', 1)] },
  ]

  expect(
    oneCardPerDesktop(rows).map((row) => [row.sessionId, row.inputRequests.map((r) => r.id)]),
  ).toEqual([['b', ['first']]])
})

test('another display or computer keeps its own card', () => {
  const rows = [
    { inputRequests: [card('a', 1)] },
    { inputRequests: [card('b', 2, 1)] },
    { inputRequests: [card('c', 3, 0, 'pc')] },
  ]

  expect(oneCardPerDesktop(rows)).toHaveLength(3)
})

test("another owner's or team's card of a same-named screen is not a duplicate", () => {
  const rows = [
    { userId: 'u1', teamId: 't1', inputRequests: [card('a', 1)] },
    { userId: 'u2', teamId: 't1', inputRequests: [card('b', 2)] },
    { userId: 'u1', teamId: 't2', inputRequests: [card('c', 3)] },
  ]

  expect(oneCardPerDesktop(rows)).toHaveLength(3)
})

test('a Task keeps its other questions when its card is the duplicate', () => {
  const rows = [
    { sessionId: 'a', inputRequests: [card('first', 1)] },
    { sessionId: 'b', inputRequests: [card('late', 2), ask('q')] },
    { sessionId: 'c' },
  ]

  expect(oneCardPerDesktop(rows)).toEqual([
    rows[0]!,
    { sessionId: 'b', inputRequests: [ask('q')] },
    rows[2]!,
  ])
})
