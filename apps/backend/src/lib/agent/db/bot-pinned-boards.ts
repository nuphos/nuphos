import { ObjectId } from 'mongodb'

import { creatorInTeam } from '@/lib/boards/holder'
import { ACCESS_PROJECTION, canReadBoard, visibilityOf } from '@/lib/boards/visibility'
import { boards } from '@/models/boards'

import { BOT } from './access'
import { agentConversations } from './shared'

import type { BoardViewer } from '@/lib/boards/visibility'

// An archived Bot keeps its pins, unread and unchanged, until it is restored.
const LIVE_BOT = { ...BOT, archivedAt: { $exists: false } }

/** A Bot's details list at most this many Boards. */
export const MAX_PINNED_BOARDS = 20

export type PinnedBoard = { id: string; title: string }

/**
 * The live Boards of this team among `ids`, in that order; deleted or foreign ones drop out.
 * With a `viewer`, so do the Boards that member cannot read: a pin never shows a Board's
 * title to someone it is not shared with.
 */
export async function pinnedBoards(
  teamId: string,
  ids: readonly string[],
  viewer?: BoardViewer,
): Promise<PinnedBoard[]> {
  const valid = ids.filter((id) => ObjectId.isValid(id))

  if (!valid.length) return []
  const found = await boards()
    .find(
      {
        _id: { $in: valid.map((id) => new ObjectId(id)) },
        teamId,
        deletedAt: { $exists: false },
      },
      { projection: { title: 1, ...ACCESS_PROJECTION } },
    )
    .toArray()
  const shown = await Promise.all(
    found.map(async (board) => {
      if (!viewer || visibilityOf(board) === 'team') return board
      const inTeam = await creatorInTeam(teamId, board, viewer)

      return canReadBoard(board, viewer, inTeam) ? board : null
    }),
  )
  const titles = new Map(
    shown.flatMap((board) => (board ? [[board._id.toHexString(), board.title] as const] : [])),
  )

  return valid.flatMap((id) => {
    const title = titles.get(id)

    return title === undefined ? [] : [{ id, title }]
  })
}

/**
 * The team's live Bot with this chat id, whoever owns it; null for a Task, a chat, an archived
 * Bot or another team's. The caller checks who may see it: a private Bot is its owner's alone.
 */
export function teamBot(sessionId: string, teamId: string) {
  return agentConversations().findOne(
    { sessionId, teamId, ...LIVE_BOT },
    { projection: { sessionId: 1, userId: 1, teamId: 1, public: 1, pinnedBoardIds: 1 } },
  )
}

/** Forgets the pins whose Board is gone, so a deleted Board does not keep one of the places. */
export async function forgetDeletedPins(sessionId: string, teamId: string, ids: readonly string[]) {
  const live = new Set((await pinnedBoards(teamId, ids)).map((board) => board.id))
  const gone = ids.filter((id) => !live.has(id))

  if (!gone.length) return
  await agentConversations().updateOne(
    { sessionId, teamId },
    { $pull: { pinnedBoardIds: { $in: gone } } },
  )
}

const ownBot = (sessionId: string, userId: string, teamId: string) => ({
  sessionId,
  userId,
  teamId,
  ...LIVE_BOT,
})

/**
 * The owner pins a Board to a Bot, or unpins it; the caller checks the owner can read the Board.
 * False when the Bot is not theirs, or it already lists the most it may.
 */
export async function setBotPinnedBoard(
  sessionId: string,
  userId: string,
  teamId: string,
  boardId: string,
  pinned: boolean,
): Promise<boolean> {
  if (!pinned) {
    const result = await agentConversations().updateOne(ownBot(sessionId, userId, teamId), {
      $pull: { pinnedBoardIds: boardId },
    })

    return result.matchedCount > 0
  }
  const result = await agentConversations().updateOne(
    {
      ...ownBot(sessionId, userId, teamId),
      $or: [
        { pinnedBoardIds: boardId },
        { [`pinnedBoardIds.${String(MAX_PINNED_BOARDS - 1)}`]: { $exists: false } },
      ],
    },
    { $addToSet: { pinnedBoardIds: boardId } },
  )

  return result.matchedCount > 0
}
