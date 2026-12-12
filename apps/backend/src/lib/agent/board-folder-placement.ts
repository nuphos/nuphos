import { ObjectId } from 'mongodb'

import { mongo } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { boardFolders } from '@/models/board-folders'

import type { ClientSession } from 'mongodb'

export function activeFolder(teamId: string, id: ObjectId) {
  return { _id: id, teamId, active: true }
}

export function folderNotFound() {
  return new AppError(404, 'board_folder_not_found', 'Board folder not found')
}

export async function lockBoardFolder(teamId: string, id: ObjectId, session: ClientSession) {
  // A real write makes assignment and deletion conflict even under snapshot isolation.
  const result = await boardFolders().updateOne(
    activeFolder(teamId, id),
    { $inc: { placementRevision: 1 } },
    { session },
  )

  if (!result.matchedCount) throw folderNotFound()
}

export function placeBoard<T>(
  teamId: string,
  folderId: string | null | undefined,
  write: (session?: ClientSession) => Promise<T>,
): Promise<T> {
  if (!folderId) return write()

  return mongo.withSession((session) =>
    session.withTransaction(async () => {
      await lockBoardFolder(teamId, new ObjectId(folderId), session)

      return write(session)
    }),
  )
}
