import { randomUUID } from 'node:crypto'

import { Hono } from 'hono'

import {
  createItemSchema,
  deleteItemSchema,
  MAX_ITEMS,
  serializeItem,
  updateItemSchema,
} from '@/lib/agent/board-item-schema'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { boards } from '@/models/boards'

import { boardFilter, checkBoard, loadBoard } from './board-access'

import type { TeamAuthVariables } from '@/middleware/auth'

/** A board's items are as visible, and as editable, as the board. */
export const boardItemsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

boardItemsRoutes.get('/', async (c) => {
  const { items } = (await loadBoard(c)).board

  return c.json({ items: items.map(serializeItem) })
})

boardItemsRoutes.post('/', zv('json', createItemSchema), async (c) => {
  await checkBoard(c, 'edit')
  const item = { id: randomUUID(), version: 1, dataJson: c.req.valid('json').data }
  const result = await boards().updateOne(
    { ...boardFilter(c), [`items.${String(MAX_ITEMS - 1)}`]: { $exists: false } },
    { $push: { items: item }, $currentDate: { updatedAt: true } },
  )

  if (!result.matchedCount) {
    await checkBoard(c, 'edit')
    throw new AppError(409, 'board_item_limit', 'Board has reached its item limit')
  }

  return c.json(serializeItem(item), 201)
})

boardItemsRoutes.get('/:itemId', async (c) => {
  const item = (await loadBoard(c)).board.items.find(({ id }) => id === c.req.param('itemId'))

  if (!item) throw new AppError(404, 'board_item_not_found', 'Board item not found')

  return c.json(serializeItem(item))
})

boardItemsRoutes.patch('/:itemId', zv('json', updateItemSchema), async (c) => {
  await checkBoard(c, 'edit')
  const id = c.req.param('itemId')
  const { data, version } = c.req.valid('json')
  const item = { id, version: version + 1, dataJson: data }
  const result = await boards().updateOne(
    { ...boardFilter(c), items: { $elemMatch: { id, version } } },
    { $set: { 'items.$': item }, $currentDate: { updatedAt: true } },
  )

  if (!result.matchedCount) {
    await checkBoard(c, 'edit')
    throw new AppError(409, 'board_item_conflict', 'Board item changed or was deleted')
  }

  return c.json(serializeItem(item))
})

boardItemsRoutes.delete('/:itemId', zv('json', deleteItemSchema), async (c) => {
  await checkBoard(c, 'edit')
  const id = c.req.param('itemId')
  const { version } = c.req.valid('json')
  const result = await boards().updateOne(
    { ...boardFilter(c), items: { $elemMatch: { id, version } } },
    { $pull: { items: { id, version } }, $currentDate: { updatedAt: true } },
  )

  if (!result.matchedCount) {
    await checkBoard(c, 'edit')
    throw new AppError(409, 'board_item_conflict', 'Board item changed or was deleted')
  }

  return c.body(null, 204)
})
