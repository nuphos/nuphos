// A Board saved from a chat artifact remembers it, so saving again updates that Board
// instead of adding a copy, and the agent can find the Board from the artifact.
import { z } from 'zod'

import { getReadableConversation } from '@/lib/agent/db'
import { creatorInTeam } from '@/lib/boards/holder'
import { ACCESS_PROJECTION, canEditBoard, readableFilter } from '@/lib/boards/visibility'
import { AppError } from '@/lib/errors'
import { boards } from '@/models/boards'

import type { BoardViewer } from '@/lib/boards/visibility'
import type { BoardSource } from '@/models/boards'
import type { ObjectId } from 'mongodb'

export const artifactSourceSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    artifactId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u),
  })
  .strict()

// How many Boards saved from one artifact a save looks through for the saver's own.
const SAVED_BOARDS = 50

function sourceFilter(teamId: string, source: BoardSource) {
  return {
    teamId,
    // The index on these fields is partial: MongoDB uses it only when the query says this.
    source: { $exists: true },
    'source.sessionId': source.sessionId,
    'source.artifactId': source.artifactId,
    deletedAt: { $exists: false },
  }
}

/** Put a newer page on a live Board saved from an artifact. Its title, items, place
 *  and sharing stay. Null when the Board is gone. */
export function updateArtifactBoard(teamId: string, boardId: ObjectId, html: string) {
  return boards().findOneAndUpdate(
    { _id: boardId, teamId, deletedAt: { $exists: false } },
    { $set: { html }, $currentDate: { updatedAt: true } },
    { returnDocument: 'after' },
  )
}

/**
 * The id of the live Board saved from this artifact, if there is one. With a `userId`, only
 * a Board any member in their place could read: the team's, their own, or one that names them.
 */
export async function artifactBoardId(teamId: string, source: BoardSource, userId?: string) {
  const board = await boards().findOne(
    {
      ...sourceFilter(teamId, source),
      ...(userId ? readableFilter({ userId, role: 'VIEWER' }) : {}),
    },
    { projection: { _id: 1 }, sort: { updatedAt: -1 } },
  )

  return board?._id.toHexString() ?? null
}

/**
 * The newest live Board saved from this artifact that the viewer may change. Null when there
 * is none, so saving adds their own Board instead: one artifact can then have a Board per
 * saver, and each later save lands on the saver's own.
 */
export async function editableArtifactBoard(
  teamId: string,
  source: BoardSource,
  viewer: BoardViewer,
) {
  const saved = await boards()
    .find(sourceFilter(teamId, source), { projection: { _id: 1, ...ACCESS_PROJECTION } })
    .sort({ updatedAt: -1 })
    .limit(SAVED_BOARDS)
    .toArray()

  for (const board of saved) {
    if (canEditBoard(board, viewer, await creatorInTeam(teamId, board, viewer))) return board._id
  }

  return null
}

/** A save that names its artifact updates the live Board saved from it, if the saver may
 *  edit that Board. The saver must be able to read the chat the artifact is in. Null when
 *  there is nothing they may update. */
export async function reuseArtifactBoard(
  teamId: string,
  viewer: BoardViewer,
  input: { source?: BoardSource; html: string },
) {
  if (!input.source) return null
  const conversation = await getReadableConversation(input.source.sessionId, viewer.userId, teamId)

  if (!conversation) {
    throw new AppError(404, 'conversation_not_found', 'Conversation not found')
  }

  const boardId = await editableArtifactBoard(teamId, input.source, viewer)

  return boardId ? updateArtifactBoard(teamId, boardId, input.html) : null
}
