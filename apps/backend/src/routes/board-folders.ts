import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { MongoServerError, ObjectId } from 'mongodb'
import { z } from 'zod'

import { activeFolder, folderNotFound, lockBoardFolder } from '@/lib/agent/board-folder-placement'
import { anchorSchema, moveInOrder } from '@/lib/agent/board-order'
import { readableFilter } from '@/lib/boards/visibility'
import { withTransaction } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { boardFolders } from '@/models/board-folders'
import { boards } from '@/models/boards'

import { assertAnchorReadable, viewerOf } from './board-access'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { BoardFolder } from '@/models/board-folders'

const nameSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict()
const positionSchema = z.object({ before: anchorSchema }).strict()
const edit = requireTeamRole('ADMINISTRATOR', 'EDITOR')

export const boardFoldersRoutes = new Hono<{ Variables: TeamAuthVariables }>()

boardFoldersRoutes.use('*', bodyLimit({ maxSize: 4096 }))

function serialize(folder: BoardFolder) {
  const { _id, name, position, createdAt, updatedAt } = folder

  return { id: _id.toHexString(), name, position: position ?? null, createdAt, updatedAt }
}

function folderName(name: string) {
  return { name, normalizedName: name.normalize('NFKC').toLowerCase().trim() }
}

async function withUniqueName<T>(write: () => Promise<T>) {
  try {
    return await write()
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11_000) {
      throw new AppError(409, 'folder_name_conflict', 'A folder with this name already exists')
    }
    throw error
  }
}

boardFoldersRoutes.get('/', async (c) => {
  const folders = await boardFolders()
    .find({ teamId: c.get('teamId'), active: true })
    .sort({ normalizedName: 1 })
    .toArray()

  return c.json({ folders: folders.map(serialize) })
})

boardFoldersRoutes.post('/', edit, zv('json', nameSchema), async (c) => {
  const now = new Date()
  const folder: BoardFolder = {
    _id: new ObjectId(),
    teamId: c.get('teamId'),
    ...folderName(c.req.valid('json').name),
    active: true,
    createdAt: now,
    updatedAt: now,
  }

  await withUniqueName(() => boardFolders().insertOne(folder))

  return c.json(serialize(folder), 201)
})

boardFoldersRoutes.patch('/:folderId', edit, zv('json', nameSchema), async (c) => {
  const filter = activeFolder(c.get('teamId'), parseObjectId(c.req.param('folderId'), 'folderId'))
  const fields = folderName(c.req.valid('json').name)
  const folder = await withUniqueName(() =>
    boardFolders().findOneAndUpdate(
      filter,
      { $set: fields, $currentDate: { updatedAt: true } },
      { returnDocument: 'after' },
    ),
  )

  if (!folder) throw folderNotFound()

  return c.json(serialize(folder))
})

// Folders share the top level with the boards in no folder; `before` may name either.
boardFoldersRoutes.put('/:folderId/position', edit, zv('json', positionSchema), async (c) => {
  const teamId = c.get('teamId')
  const id = parseObjectId(c.req.param('folderId'), 'folderId')

  if (!(await boardFolders().findOne(activeFolder(teamId, id), { projection: { _id: 1 } }))) {
    throw folderNotFound()
  }
  await assertAnchorReadable(c, c.req.valid('json').before)
  await moveInOrder(
    { teamId, folderId: null },
    id.toHexString(),
    c.req.valid('json').before,
    async (position, session) => {
      const result = await boardFolders().updateOne(
        activeFolder(teamId, id),
        { $set: { position } },
        { session },
      )

      return result.matchedCount > 0
    },
  )
  const folder = await boardFolders().findOne(activeFolder(teamId, id))

  if (!folder) throw folderNotFound()

  return c.json(serialize(folder))
})

boardFoldersRoutes.delete('/:folderId', edit, async (c) => {
  const teamId = c.get('teamId')
  const id = parseObjectId(c.req.param('folderId'), 'folderId')

  await withTransaction(async (session) => {
    await lockBoardFolder(teamId, id, session)
    const inFolder = { teamId, folderId: id.toHexString(), deletedAt: { $exists: false } }
    const occupied = await boards().findOne(
      { ...inFolder, ...readableFilter(viewerOf(c)) },
      { session, projection: { _id: 1 } },
    )

    if (occupied) throw new AppError(409, 'folder_not_empty', 'Move its boards before deleting')
    // Boards the caller cannot see are not theirs to move, and must not keep a folder
    // that looks empty from being deleted: they return to the top level.
    await boards().updateMany(
      inFolder,
      { $set: { folderId: null }, $unset: { position: '' } },
      { session },
    )
    await boardFolders().updateOne(
      activeFolder(teamId, id),
      { $set: { active: false }, $currentDate: { deletedAt: true, updatedAt: true } },
      { session },
    )
  })

  return c.body(null, 204)
})
