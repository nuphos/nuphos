import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { staleOrder } from '@/lib/agent/board-order'
import { creatorInTeam } from '@/lib/boards/holder'
import { findBoard, findBoardAccess, liveBoard } from '@/lib/boards/queries'
import {
  canDeleteBoard,
  canDo,
  canEditBoard,
  canReadBoard,
  canShareBoard,
  holdsBoard,
  visibilityOf,
} from '@/lib/boards/visibility'
import { currentMemberIds } from '@/lib/dashboards/members'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'

import type { BoardRef } from '@/lib/boards/queries'
import type { BoardAccessFields, BoardNeed, BoardViewer } from '@/lib/boards/visibility'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { BoardMember, BoardVisibility } from '@/models/boards'
import type { Context } from 'hono'

export type BoardContext = Context<{ Variables: TeamAuthVariables }>

const MAX_MEMBERS = 200

export const sharingSchema = {
  visibility: z.enum(['private', 'team', 'members']).optional(),
  members: z
    .array(
      z
        .object({
          userId: z
            .string()
            .regex(/^[0-9a-f]{24}$/iu)
            .toLowerCase(),
          access: z.enum(['view', 'edit']),
        })
        .strict(),
    )
    .max(MAX_MEMBERS)
    .optional(),
}

type SharingInput = { visibility?: BoardVisibility; members?: BoardMember[] }

/** The member asking, as the visibility rules read them. A Bot asks as its owner. */
export function viewerOf(c: BoardContext): BoardViewer {
  return { userId: c.get('userId'), role: c.get('teamRole') }
}

/** The board the request names, in the team its caller was verified for. */
export function boardRef(c: BoardContext): BoardRef {
  return {
    teamId: c.get('teamId'),
    boardId: parseObjectId(c.req.param('boardId') ?? '', 'boardId'),
  }
}

export function boardFilter(c: BoardContext) {
  return liveBoard(boardRef(c))
}

export function boardNotFound() {
  return new AppError(404, 'board_not_found', 'Board not found')
}

/**
 * Throws unless `viewer` may do `need` with `board`. A board they cannot read
 * reads as not found, so its existence is not confirmed.
 */
export function assertBoardAccess<T extends BoardAccessFields>(
  board: T | null,
  viewer: BoardViewer,
  need: BoardNeed,
  inTeam: boolean,
): asserts board is T {
  if (!board || !canReadBoard(board, viewer, inTeam)) throw boardNotFound()
  if (!canDo(board, viewer, need, inTeam)) {
    throw new AppError(403, 'forbidden', 'You can view this board but not change it')
  }
}

/** The whole board, once `need` is allowed. */
export async function loadBoard(c: BoardContext, need: BoardNeed = 'read') {
  const viewer = viewerOf(c)
  const board = await findBoard(boardRef(c))
  const inTeam = board ? await creatorInTeam(c.get('teamId'), board, viewer) : true

  assertBoardAccess(board, viewer, need, inTeam)

  return { board, viewer, inTeam }
}

/** Checks `need` without reading the page and its items; a write then follows. */
export async function checkBoard(c: BoardContext, need: BoardNeed) {
  const viewer = viewerOf(c)
  const board = await findBoardAccess(boardRef(c))
  const inTeam = board ? await creatorInTeam(c.get('teamId'), board, viewer) : true

  assertBoardAccess(board, viewer, need, inTeam)

  return { access: board as BoardAccessFields, viewer, inTeam }
}

/** What a response says about who sees the board and what the caller may do with it. */
export function sharingOf(board: BoardAccessFields, viewer: BoardViewer, inTeam: boolean) {
  return {
    visibility: visibilityOf(board),
    createdBy: board.createdBy ?? null,
    members: visibilityOf(board) === 'members' ? (board.members ?? []) : [],
    access: canEditBoard(board, viewer, inTeam) ? ('edit' as const) : ('view' as const),
    canShare: canShareBoard(board, viewer, visibilityOf(board), inTeam),
    canDelete: canDeleteBoard(board, viewer, inTeam),
  }
}

/** The members a board may name: each once, in the team, and never its holder. */
export async function checkMembers(teamId: string, holderId: string, members: BoardMember[]) {
  const ids = new Set(members.map((member) => member.userId))
  const current = await currentMemberIds(parseObjectId(teamId, 'teamId'))

  if (ids.size !== members.length || ids.has(holderId)) {
    throw new AppError(400, 'board_members_invalid', 'List each member once, without the holder')
  }
  if (members.some((member) => !current.has(member.userId))) {
    throw new AppError(400, 'board_members_invalid', 'A listed member is not in this team')
  }

  return members
}

/**
 * What a change of sharing stores, or null when the request asks for none.
 * Whoever shares a board holds it from then on: for its creator nothing
 * changes, and an Administrator takes over one that had no holder left.
 */
export async function sharingUpdate(
  teamId: string,
  board: BoardAccessFields,
  viewer: BoardViewer,
  input: SharingInput,
  inTeam: boolean,
) {
  if (input.visibility === undefined && input.members === undefined) return null
  const to = input.visibility ?? visibilityOf(board)

  if (input.members !== undefined && to !== 'members') {
    throw new AppError(400, 'board_members_invalid', 'Only a board shared with members lists any')
  }
  if (!canShareBoard(board, viewer, to, inTeam)) {
    throw new AppError(
      403,
      'forbidden',
      holdsBoard(board, viewer, inTeam)
        ? 'Sharing a team board takes one of: ADMINISTRATOR, EDITOR'
        : "Only the board's holder can choose who sees it",
    )
  }
  const set: BoardAccessFields = { visibility: to, createdBy: viewer.userId }
  const unset: { members?: '' } = {}

  if (to === 'members') {
    set.members = await checkMembers(teamId, viewer.userId, input.members ?? board.members ?? [])
  } else unset.members = ''

  return { set, unset }
}

/** A `before` that names a board the caller cannot read is treated as one that is gone. */
export async function assertAnchorReadable(c: BoardContext, before: string | null) {
  if (!before) return
  const viewer = viewerOf(c)
  const teamId = c.get('teamId')
  const anchor = await findBoardAccess({ teamId, boardId: new ObjectId(before) })

  if (anchor && !canReadBoard(anchor, viewer, await creatorInTeam(teamId, anchor, viewer))) {
    throw staleOrder()
  }
}
