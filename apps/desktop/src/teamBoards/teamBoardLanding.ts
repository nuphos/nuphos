/**
 * Where a switch to Boards lands. The sidebar tab, a swipe and Ctrl+4 all open the page with
 * no board named; the page answers with the board the team last had open, decided here so
 * no React is in the way of reading it.
 */
export type TeamBoardLanding =
  /** Open this board. */
  | { open: string }
  /** The remembered board is not the team's any more: forget it, and the list stays. */
  | { forget: true }
  /** Nothing to do. */
  | null

export function teamBoardLanding(state: {
  /** The page's filter: a board's id, or '' for the list. */
  boardId: string
  /** The board this team last had open. */
  remembered: string | null
  /** The team's boards, once a list has been read; null while none has. */
  ids: readonly string[] | null
  /** "All Boards" was asked for in this visit, so the list is where the page belongs. */
  atList: boolean
}): TeamBoardLanding {
  const { boardId, remembered, ids, atList } = state

  // A board is already open, the list was asked for, or there is nothing to land on.
  if (boardId || atList || !remembered) return null
  // A board no list of the team's holds was deleted, or is no longer this member's to
  // read: the list is the answer, not the board page's "This Board was deleted".
  if (ids && !ids.includes(remembered)) return { forget: true }

  // Without waiting for the list: the board is read either way, and a switch that must
  // first fetch a list is a switch that stutters.
  return { open: remembered }
}
