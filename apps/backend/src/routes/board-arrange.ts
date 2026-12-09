import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import { anchorSchema, boardsInScope, moveInOrder } from '@/lib/agent/board-order'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { boards } from '@/models/boards'

import { summary } from './boards'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

const boardPositionSchema = z
  .object({ before: anchorSchema, folderId: anchorSchema.optional() })
  .strict()
const edit = requireTeamRole('ADMINISTRATOR', 'EDITOR')

type ArrangeContext = Context<{ Variables: TeamAuthVariables }>

/**
 * The team's shared arrangement of its Boards: where each board sits in its
 * folder (or at the top level) and which boards are pinned. Changes reach
 * every client through the existing `board-change` events.
 */
export const boardArrangeRoutes = new Hono<{ Variables: TeamAuthVariables }>()

boardArrangeRoutes.use('*', bodyLimit({ maxSize: 4096 }))

function liveBoard(c: ArrangeContext) {
  return {
    _id: parseObjectId(c.req.param('boardId') ?? '', 'boardId'),
    teamId: c.get('teamId'),
    deletedAt: { $exists: false },
  }
}

function boardNotFound() {
  return new AppError(404, 'board_not_found', 'Board not found')
}

async function respond(c: ArrangeContext) {
  const board = await boards().findOne(liveBoard(c))

  if (!board) throw boardNotFound()

  return c.json(summary(board))
}

boardArrangeRoutes.put('/:boardId/position', edit, zv('json', boardPositionSchema), async (c) => {
  const { before, folderId } = c.req.valid('json')
  const filter = liveBoard(c)
  const current = await boards().findOne(filter, { projection: { folderId: 1 } })

  if (!current) throw boardNotFound()
  const moving = folderId !== undefined
  const scope = { teamId: filter.teamId, folderId: moving ? folderId : (current.folderId ?? null) }

  await moveInOrder(scope, filter._id.toHexString(), before, async (position, session) => {
    // Without a folderId the board must still be where it was read, or its new
    // position would be measured against a list it has since left.
    const where = moving ? filter : { ...filter, ...boardsInScope(scope) }
    const result = await boards().updateOne(
      where,
      { $set: { position, ...(moving ? { folderId } : {}) } },
      { session },
    )

    return result.matchedCount > 0
  })

  return respond(c)
})

boardArrangeRoutes.put('/:boardId/pin', edit, async (c) => {
  const filter = liveBoard(c)

  // Pinning twice keeps the first time, so the pinned list keeps its order.
  await boards().updateOne(
    { ...filter, pinnedAt: { $exists: false } },
    { $currentDate: { pinnedAt: true } },
  )

  return respond(c)
})

boardArrangeRoutes.delete('/:boardId/pin', edit, async (c) => {
  await boards().updateOne(liveBoard(c), { $unset: { pinnedAt: '' } })

  return respond(c)
})
