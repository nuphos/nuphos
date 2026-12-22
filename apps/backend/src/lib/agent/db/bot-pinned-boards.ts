import { ObjectId } from 'mongodb'

import { boards } from '@/models/boards'

import { agentConversations } from './shared'

/** A Bot's details list at most this many Boards. */
export const MAX_PINNED_BOARDS = 20

export type PinnedBoard = { id: string; title: string }

/** The live Boards of this team among `ids`, in that order; deleted or foreign ones drop out. */
export async function pinnedBoards(teamId: string, ids: readonly string[]): Promise<PinnedBoard[]> {
  const valid = ids.filter((id) => ObjectId.isValid(id))

  if (!valid.length) return []
  const found = await boards()
    .find(
      {
        _id: { $in: valid.map((id) => new ObjectId(id)) },
        teamId,
        deletedAt: { $exists: false },
      },
      { projection: { title: 1 } },
    )
    .toArray()
  const titles = new Map(found.map((board) => [board._id.toHexString(), board.title]))

  return valid.flatMap((id) => {
    const title = titles.get(id)

    return title === undefined ? [] : [{ id, title }]
  })
}

/** The team's Bot with this chat id, whoever owns it; null for a Task, a chat or another team's. */
export function teamBot(sessionId: string, teamId: string) {
  return agentConversations().findOne(
    { sessionId, teamId, kind: { $ne: 'channel' as const }, avatar: { $exists: true } },
    { projection: { sessionId: 1, userId: 1, teamId: 1, pinnedBoardIds: 1 } },
  )
}

const ownBot = (sessionId: string, userId: string, teamId: string) => ({
  sessionId,
  userId,
  teamId,
  kind: { $ne: 'channel' as const },
  avatar: { $exists: true },
})

/**
 * The owner pins a Board to a Bot, or unpins it; the caller checks the Board is the team's.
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
