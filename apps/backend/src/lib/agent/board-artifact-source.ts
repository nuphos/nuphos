// A Board saved from a chat artifact remembers it, so saving again updates that Board
// instead of adding a copy, and the agent can find the Board from the artifact.
import { z } from 'zod'

import { getReadableConversation } from '@/lib/agent/db'
import { AppError } from '@/lib/errors'
import { boards } from '@/models/boards'

import type { BoardSource } from '@/models/boards'

export const artifactSourceSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    artifactId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u),
  })
  .strict()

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

/** Put a newer page on the live Board saved from this artifact. Its title, items and
 *  place stay. Null when the artifact has no live Board yet. */
export function updateArtifactBoard(teamId: string, source: BoardSource, html: string) {
  return boards().findOneAndUpdate(
    sourceFilter(teamId, source),
    { $set: { html }, $currentDate: { updatedAt: true } },
    { returnDocument: 'after', sort: { updatedAt: -1 } },
  )
}

/** The id of the live Board saved from this artifact, if there is one. */
export async function artifactBoardId(teamId: string, source: BoardSource) {
  const board = await boards().findOne(sourceFilter(teamId, source), {
    projection: { _id: 1 },
    sort: { updatedAt: -1 },
  })

  return board?._id.toHexString() ?? null
}

/** A save that names its artifact updates the live Board saved from it. The saver must be
 *  able to read the chat the artifact is in. Null when there is nothing to update. */
export async function reuseArtifactBoard(
  teamId: string,
  userId: string,
  input: { source?: BoardSource; html: string },
) {
  if (!input.source) return null
  const conversation = await getReadableConversation(input.source.sessionId, userId, teamId)

  if (!conversation) {
    throw new AppError(404, 'conversation_not_found', 'Conversation not found')
  }

  return updateArtifactBoard(teamId, input.source, input.html)
}
