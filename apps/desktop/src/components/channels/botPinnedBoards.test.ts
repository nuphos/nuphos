import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pinCandidates, pinnedBoardHref } from './botPinnedBoards.ts'

const board = (id: string, botId: string | null, updatedAt: string) => ({
  id,
  title: id,
  botId,
  createdAt: updatedAt,
  updatedAt,
})

test("the Bot's own Boards come first, newest first, without the ones already pinned", () => {
  const boards = [
    board('team-old', null, '2026-01-01'),
    board('mine-old', 'bot', '2026-01-02'),
    board('other-bot', 'bot-2', '2026-03-01'),
    board('mine-new', 'bot', '2026-02-01'),
    board('pinned', 'bot', '2026-04-01'),
  ]

  assert.deepEqual(
    pinCandidates(boards, [{ id: 'pinned', title: 'pinned' }], 'bot').map((one) => one.id),
    ['mine-new', 'mine-old', 'other-bot', 'team-old'],
  )
})

test('a pinned Board opens on the Boards page of its team', () => {
  assert.equal(pinnedBoardHref('t 1', 'b/2'), '/teams/t%201/boards/b%2F2')
})
