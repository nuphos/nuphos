import type { NuphosTeamRole } from '@/lib/identity/types'
import type { Board, BoardVisibility } from '@/models/boards'

/** Who is asking: the member and their role in the board's team. */
export type BoardViewer = { userId: string; role: NuphosTeamRole }

/** What the caller needs to do with a board. */
export type BoardNeed = 'read' | 'edit' | 'delete'

/** The fields the rules read. A projection that drops one reads the board wrong. */
export type BoardAccessFields = Pick<Board, 'createdBy' | 'visibility' | 'members'>

export const ACCESS_PROJECTION = { createdBy: 1, visibility: 1, members: 1 } as const

const writesTeam = (role: NuphosTeamRole) => role === 'ADMINISTRATOR' || role === 'EDITOR'

/** A board with no visibility stored is a team board. */
export function visibilityOf(board: Pick<Board, 'visibility'>): BoardVisibility {
  return board.visibility ?? 'team'
}

/**
 * Who holds a board: its creator while they are in the team. A board with no
 * creator stored, or whose creator left, is held by any Administrator, who can
 * then take it over. `creatorInTeam` only matters for that last case, and every
 * caller passes it: one that has not looked it up would otherwise read the board wrong.
 */
export function holdsBoard(
  board: BoardAccessFields,
  viewer: BoardViewer,
  creatorInTeam: boolean,
): boolean {
  if (board.createdBy === viewer.userId) return true

  return viewer.role === 'ADMINISTRATOR' && (!board.createdBy || !creatorInTeam)
}

function grantOf(board: BoardAccessFields, viewer: BoardViewer) {
  if (visibilityOf(board) !== 'members') return

  return board.members?.find((member) => member.userId === viewer.userId)?.access
}

/** A team board is the team's; any other is its holder's and the members it names. */
export function canReadBoard(
  board: BoardAccessFields,
  viewer: BoardViewer,
  creatorInTeam: boolean,
): boolean {
  if (visibilityOf(board) === 'team') return true

  return holdsBoard(board, viewer, creatorInTeam) || grantOf(board, viewer) !== undefined
}

/**
 * A team board is edited by Administrators and Editors, as before. Any other is
 * edited by its holder, and by the members it names with 'edit' who also write in
 * the team: a grant is capped at the team role, so it never lifts a Viewer above reading.
 */
export function canEditBoard(
  board: BoardAccessFields,
  viewer: BoardViewer,
  creatorInTeam: boolean,
): boolean {
  if (visibilityOf(board) === 'team') return writesTeam(viewer.role)

  return (
    holdsBoard(board, viewer, creatorInTeam) ||
    (writesTeam(viewer.role) && grantOf(board, viewer) === 'edit')
  )
}

/**
 * A team board is deleted by whoever edits it, as before. Any other is deleted
 * by its holder alone: a member it names may change it, not remove it.
 */
export function canDeleteBoard(
  board: BoardAccessFields,
  viewer: BoardViewer,
  creatorInTeam: boolean,
): boolean {
  return visibilityOf(board) === 'team'
    ? writesTeam(viewer.role)
    : holdsBoard(board, viewer, creatorInTeam)
}

export function canDo(
  board: BoardAccessFields,
  viewer: BoardViewer,
  need: BoardNeed,
  creatorInTeam: boolean,
): boolean {
  if (need === 'read') return canReadBoard(board, viewer, creatorInTeam)

  return need === 'edit'
    ? canEditBoard(board, viewer, creatorInTeam)
    : canDeleteBoard(board, viewer, creatorInTeam)
}

/**
 * Choosing who sees a board, and which members, takes its holder. A team board
 * is only changed by a team write role, so sharing a board with the whole team,
 * or changing who sees one that is the team's now, takes that role as well.
 */
export function canShareBoard(
  board: BoardAccessFields,
  viewer: BoardViewer,
  to: BoardVisibility,
  creatorInTeam: boolean,
): boolean {
  if (!holdsBoard(board, viewer, creatorInTeam)) return false

  return (visibilityOf(board) !== 'team' && to !== 'team') || writesTeam(viewer.role)
}

/**
 * The boards a list returns for a member: every team board, their own, and the
 * ones that name them. An Administrator also gets the boards with no creator.
 * A board whose creator left needs the team's members, so it is not matched here.
 */
export function readableFilter(viewer: BoardViewer) {
  return {
    $or: [
      { visibility: { $nin: ['private' as const, 'members' as const] } },
      { createdBy: viewer.userId },
      { visibility: 'members' as const, 'members.userId': viewer.userId },
      ...(viewer.role === 'ADMINISTRATOR' ? [{ createdBy: { $exists: false } }] : []),
    ],
  }
}
