import type { BotPinnedBoard } from '../../api/bot-directory-types'
import type { TeamBoardSummary } from '../../api/team-board-types'

/** Where a pinned Board opens: the team's Boards page on that Board. */
export const pinnedBoardHref = (teamId: string, boardId: string) =>
  `/teams/${encodeURIComponent(teamId)}/boards/${encodeURIComponent(boardId)}`

/**
 * The Boards the owner may still pin to a Bot: the ones made for this Bot first, then the
 * team's others, each group most recently changed first.
 */
export function pinCandidates(
  boards: readonly TeamBoardSummary[],
  pinned: readonly BotPinnedBoard[],
  bot: string,
): TeamBoardSummary[] {
  const taken = new Set(pinned.map((board) => board.id))
  const recent = (a: TeamBoardSummary, b: TeamBoardSummary) =>
    b.updatedAt.localeCompare(a.updatedAt)
  const free = boards.filter((board) => !taken.has(board.id))

  return [
    ...free.filter((board) => board.botId === bot).sort(recent),
    ...free.filter((board) => board.botId !== bot).sort(recent),
  ]
}
