import assert from 'node:assert/strict'
import { test } from 'node:test'

import { teamBoardLanding } from './teamBoardLanding.ts'

// Switching to Boards used to always show the list, however long the team had been
// working in one board. It now lands on the board it was last in; the list is what a
// board that is gone, or a team that never opened one, is left with.

test('a switch lands on the board the team was last in', () => {
  assert.deepEqual(
    teamBoardLanding({ boardId: '', remembered: 'b2', ids: ['b1', 'b2'], atList: false }),
    { open: 'b2' },
  )
})

test('it does not wait for the list to say the board is real', () => {
  assert.deepEqual(teamBoardLanding({ boardId: '', remembered: 'b2', ids: null, atList: false }), {
    open: 'b2',
  })
})

test('a team that never opened a board sees the list', () => {
  assert.equal(
    teamBoardLanding({ boardId: '', remembered: null, ids: ['b1'], atList: false }),
    null,
  )
})

test('a board already open is left alone', () => {
  assert.equal(
    teamBoardLanding({ boardId: 'b1', remembered: 'b2', ids: ['b1', 'b2'], atList: false }),
    null,
  )
})

test('a remembered board the team no longer has is forgotten, not opened', () => {
  // Deleted, or no longer this member's to read: either way it is not in their list.
  assert.deepEqual(
    teamBoardLanding({ boardId: '', remembered: 'gone', ids: ['b1'], atList: false }),
    { forget: true },
  )
})

test('All Boards is not undone by the next render', () => {
  assert.equal(
    teamBoardLanding({ boardId: '', remembered: 'b2', ids: ['b1', 'b2'], atList: true }),
    null,
  )
})
