import { randomUUID } from 'node:crypto'

import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { placeBoard } from '@/lib/agent/board-folder-placement'
import { isBot } from '@/lib/agent/db/access'
import { agentConversations } from '@/lib/agent/db/shared'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { boards } from '@/models/boards'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Board, BoardItem } from '@/models/boards'
import type { Context } from 'hono'

const boardSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    html: z.string().max(500_000),
    botId: z.string().min(1).max(128).nullable().optional(),
    folderId: z
      .string()
      .regex(/^[0-9a-f]{24}$/iu)
      .toLowerCase()
      .nullable()
      .optional(),
  })
  .strict()
const metadataSchema = boardSchema.partial().refine((input) => Object.keys(input).length > 0)

function validJson(value: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every((entry: unknown) => validJson(entry, depth + 1))
  if (value && typeof value === 'object') {
    return Object.values(value).every((entry: unknown) => validJson(entry, depth + 1))
  }

  return true
}

const dataSchema = z
  .custom<Record<string, unknown>>(
    (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
    'Expected a JSON object',
  )
  .refine(
    (value) => validJson(value),
    'Item data contains an invalid value or exceeds the nesting limit',
  )
  .transform((value) => JSON.stringify(value))
  .refine((json) => Buffer.byteLength(json) <= 16_384, 'Item data must fit within 16 KiB')
const itemVersion = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER - 1)
const createItemSchema = z.object({ data: dataSchema }).strict()
const updateItemSchema = createItemSchema.extend({ version: itemVersion })
const deleteItemSchema = z.object({ version: itemVersion }).strict()
const MAX_ITEMS = 200
const edit = requireTeamRole('ADMINISTRATOR', 'EDITOR')

type BoardContext = Context<{ Variables: TeamAuthVariables }>

export const boardsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

boardsRoutes.use('*', bodyLimit({ maxSize: 4 * 1024 * 1024 }))

function boardFilter(c: BoardContext) {
  return {
    _id: parseObjectId(c.req.param('boardId') ?? '', 'boardId'),
    teamId: c.get('teamId'),
    deletedAt: { $exists: false },
  }
}

type BoardSummaryFields = Pick<
  Board,
  '_id' | 'title' | 'botId' | 'folderId' | 'position' | 'pinnedAt' | 'createdAt' | 'updatedAt'
>

export function summary(board: BoardSummaryFields) {
  return {
    id: board._id.toHexString(),
    title: board.title,
    botId: board.botId,
    folderId: board.folderId ?? null,
    position: board.position ?? null,
    pinnedAt: board.pinnedAt ?? null,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
  }
}

function serializeItem({ id, version, dataJson }: BoardItem) {
  return { id, version, data: JSON.parse(dataJson) as Record<string, unknown> }
}

function boardNotFound() {
  return new AppError(404, 'board_not_found', 'Board not found')
}

async function loadBoard(c: BoardContext) {
  const board = await boards().findOne(boardFilter(c))

  if (!board) throw boardNotFound()

  return board
}

async function checkBot(c: BoardContext, botId: string | null | undefined) {
  if (!botId) return
  const bot = await agentConversations().findOne(
    { teamId: c.get('teamId'), userId: c.get('userId'), sessionId: botId },
    { projection: { kind: 1, avatar: 1 } },
  )

  if (!bot || !isBot(bot)) throw new AppError(404, 'bot_not_found', 'Bot not found')
}

boardsRoutes.get('/', async (c) => {
  const rows = await boards()
    .find({ teamId: c.get('teamId'), deletedAt: { $exists: false } })
    .project<BoardSummaryFields>({
      title: 1,
      botId: 1,
      folderId: 1,
      position: 1,
      pinnedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    })
    .sort({ updatedAt: -1 })
    .toArray()

  return c.json({ boards: rows.map(summary) })
})

boardsRoutes.post('/', edit, zv('json', boardSchema), async (c) => {
  const input = c.req.valid('json')

  await checkBot(c, input.botId)
  const now = new Date()
  const board: Board = {
    ...input,
    _id: new ObjectId(),
    teamId: c.get('teamId'),
    botId: input.botId ?? null,
    items: [],
    createdAt: now,
    updatedAt: now,
  }

  await placeBoard(board.teamId, board.folderId, (session) =>
    boards().insertOne(board, { session }),
  )

  return c.json({ ...summary(board), html: board.html }, 201)
})

boardsRoutes.get('/:boardId', async (c) => {
  const board = await loadBoard(c)

  return c.json({ ...summary(board), html: board.html })
})

boardsRoutes.patch('/:boardId', edit, zv('json', metadataSchema), async (c) => {
  const input = c.req.valid('json')

  await checkBot(c, input.botId)
  const filter = boardFilter(c)
  const board = await placeBoard(filter.teamId, input.folderId, (session) =>
    boards().findOneAndUpdate(
      filter,
      {
        $set: input,
        // A board moved to another folder joins the end of that folder's order.
        ...('folderId' in input ? { $unset: { position: '' } } : {}),
        $currentDate: { updatedAt: true },
      },
      { returnDocument: 'after', session },
    ),
  )

  if (!board) throw boardNotFound()

  return c.json({ ...summary(board), html: board.html })
})

boardsRoutes.delete('/:boardId', edit, async (c) => {
  const result = await boards().updateOne(boardFilter(c), {
    $set: { title: '', html: '', items: [], botId: null, folderId: null },
    $unset: { position: '', pinnedAt: '' },
    $currentDate: { deletedAt: true, updatedAt: true },
  })

  if (!result.matchedCount) throw boardNotFound()

  return c.body(null, 204)
})

boardsRoutes.get('/:boardId/items', async (c) => {
  const { items } = await loadBoard(c)

  return c.json({ items: items.map(serializeItem) })
})

boardsRoutes.post('/:boardId/items', edit, zv('json', createItemSchema), async (c) => {
  const item = { id: randomUUID(), version: 1, dataJson: c.req.valid('json').data }
  const result = await boards().updateOne(
    { ...boardFilter(c), [`items.${String(MAX_ITEMS - 1)}`]: { $exists: false } },
    { $push: { items: item }, $currentDate: { updatedAt: true } },
  )

  if (!result.matchedCount) {
    await loadBoard(c)
    throw new AppError(409, 'board_item_limit', 'Board has reached its item limit')
  }

  return c.json(serializeItem(item), 201)
})

boardsRoutes.get('/:boardId/items/:itemId', async (c) => {
  const item = (await loadBoard(c)).items.find(({ id }) => id === c.req.param('itemId'))

  if (!item) throw new AppError(404, 'board_item_not_found', 'Board item not found')

  return c.json(serializeItem(item))
})

boardsRoutes.patch('/:boardId/items/:itemId', edit, zv('json', updateItemSchema), async (c) => {
  const id = c.req.param('itemId')
  const { data, version } = c.req.valid('json')
  const item = { id, version: version + 1, dataJson: data }
  const result = await boards().updateOne(
    { ...boardFilter(c), items: { $elemMatch: { id, version } } },
    { $set: { 'items.$': item }, $currentDate: { updatedAt: true } },
  )

  if (!result.matchedCount) {
    await loadBoard(c)
    throw new AppError(409, 'board_item_conflict', 'Board item changed or was deleted')
  }

  return c.json(serializeItem(item))
})

boardsRoutes.delete('/:boardId/items/:itemId', edit, zv('json', deleteItemSchema), async (c) => {
  const id = c.req.param('itemId')
  const { version } = c.req.valid('json')
  const result = await boards().updateOne(
    { ...boardFilter(c), items: { $elemMatch: { id, version } } },
    { $pull: { items: { id, version } }, $currentDate: { updatedAt: true } },
  )

  if (!result.matchedCount) {
    await loadBoard(c)
    throw new AppError(409, 'board_item_conflict', 'Board item changed or was deleted')
  }

  return c.body(null, 204)
})
