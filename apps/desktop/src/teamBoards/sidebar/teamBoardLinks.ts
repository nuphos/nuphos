import { emptyNavigation, pageLocationForNavigation } from '../../lib/appRoutes.ts'

/** `/teams/<team>/boards[/<board>]`, the same path the router parses back. */
export function teamBoardHref(teamId: string, boardId?: string) {
  return pageLocationForNavigation(
    emptyNavigation({ kind: 'team', teamId }, 'team.boards', boardId ? { filter: boardId } : {}),
  ).href
}
