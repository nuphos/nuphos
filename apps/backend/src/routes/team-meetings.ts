import { Hono } from 'hono'
import { z } from 'zod'

import { AppError } from '@/lib/errors'
import { getGoogleMeetAutoJoinState, updateGoogleMeetAutoJoin } from '@/lib/meetings/auto-join'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'

const updateAutoJoinSchema = z
  .object({
    enabled: z.boolean(),
    botSessionId: z.string().trim().min(1).max(200).nullable().optional(),
    credentialId: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .strict()

const router = createRouter('/teams/:teamId/meetings', new Hono<{ Variables: TeamAuthVariables }>())

router.handle('teams.meetings.autoJoin.list', async (c) => {
  const state = await getGoogleMeetAutoJoinState(
    c.get('teamId'),
    c.get('userId'),
    c.get('teamRole'),
  )

  return c.json(state)
})

router.handle('teams.meetings.autoJoin.put', async (c) => {
  const raw: unknown = await c.req.json().catch(() => null)
  const parsed = updateAutoJoinSchema.safeParse(raw)

  if (!parsed.success) {
    throw new AppError(400, 'invalid_request', 'Invalid Google Meet auto-join settings')
  }

  const state = await updateGoogleMeetAutoJoin(
    {
      userId: c.get('userId'),
      teamId: c.get('teamId'),
      teamRole: c.get('teamRole'),
      client: c.req.header('x-atlas-client') ?? undefined,
    },
    parsed.data,
  )

  return c.json(state)
})

export const teamMeetingsRoutes = router.mount()
