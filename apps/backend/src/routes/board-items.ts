import { randomUUID } from 'node:crypto'

import { Hono } from 'hono'

import {
  createItemSchema,
  deleteItemSchema,
  serializeItem,
  updateItemSchema,
} from '@/lib/agent/board-item-schema'
import { addBoardItem, removeBoardItem, replaceBoardItem } from '@/lib/boards/queries'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import { boardRef, checkBoard, loadBoard } from './board-access'

import type { TeamAuthVariables } from '@/middleware/auth'

/** A board's items are as visible, and as editable, as the board. */
const router = createRouter(
  '/teams/:teamId/boards/:boardId/items',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

router.handle('teams.boards.items.list', async (c) => {
  const { items } = (await loadBoard(c)).board

  return c.json({ items: items.map(serializeItem) })
})

router.handle('teams.boards.items.create', zv('json', createItemSchema), async (c) => {
  await checkBoard(c, 'edit')
  const item = { id: randomUUID(), version: 1, dataJson: c.req.valid('json').data }

  if (!(await addBoardItem(boardRef(c), item))) {
    await checkBoard(c, 'edit')
    throw new AppError(409, 'board_item_limit', 'Board has reached its item limit')
  }

  return c.json(serializeItem(item), 201)
})

router.handle('teams.boards.items.get', async (c) => {
  const item = (await loadBoard(c)).board.items.find(({ id }) => id === c.req.param('itemId'))

  if (!item) throw new AppError(404, 'board_item_not_found', 'Board item not found')

  return c.json(serializeItem(item))
})

router.handle('teams.boards.items.update', zv('json', updateItemSchema), async (c) => {
  await checkBoard(c, 'edit')
  const { data, version } = c.req.valid('json')
  const item = { id: c.req.param('itemId'), version: version + 1, dataJson: data }

  if (!(await replaceBoardItem(boardRef(c), item, version))) {
    await checkBoard(c, 'edit')
    throw new AppError(409, 'board_item_conflict', 'Board item changed or was deleted')
  }

  return c.json(serializeItem(item))
})

router.handle('teams.boards.items.delete', zv('json', deleteItemSchema), async (c) => {
  await checkBoard(c, 'edit')
  const { version } = c.req.valid('json')

  if (!(await removeBoardItem(boardRef(c), c.req.param('itemId'), version))) {
    await checkBoard(c, 'edit')
    throw new AppError(409, 'board_item_conflict', 'Board item changed or was deleted')
  }

  return c.body(null, 204)
})

export const boardItemsRoutes = router.mount()
