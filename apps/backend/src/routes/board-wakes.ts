import { Hono } from 'hono'
import { z } from 'zod'

import { confirmBoardWake, getBoardWake, getBoardWakeTarget } from '@/lib/agent/board-wake'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

const requestId = z.string().uuid().toLowerCase()
const wakeInput = z
  .object({
    requestId,
    botId: z.string().min(1).max(128),
    // One visible line: line breaks and direction overrides could fake what a person confirms.
    action: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]+$/u),
    itemIds: z.array(z.string().regex(/^[\w-]{1,128}$/u)).max(64),
  })
  .strict()
const edit = requireTeamRole('ADMINISTRATOR', 'EDITOR')

function wakeScope(c: Context<{ Variables: TeamAuthVariables }>) {
  return {
    teamId: c.get('teamId'),
    actorId: c.get('userId'),
    boardId: parseObjectId(c.req.param('boardId') ?? '', 'boardId'),
  }
}

const router = createRouter(
  '/teams/:teamId/boards/:boardId/wake',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

router.handle('teams.boards.wake.list', edit, async (c) =>
  c.json(await getBoardWakeTarget(wakeScope(c))),
)

router.handle('teams.boards.wake.create', edit, zv('json', wakeInput), async (c) => {
  const receipt = await confirmBoardWake(wakeScope(c), c.req.valid('json'))

  return c.json(receipt, receipt.status === 'queued' ? 202 : 200)
})

router.handle('teams.boards.wake.get', edit, zv('param', z.object({ requestId })), async (c) =>
  c.json(await getBoardWake(wakeScope(c), c.req.valid('param').requestId)),
)

export const boardWakesRoutes = router.mount()
