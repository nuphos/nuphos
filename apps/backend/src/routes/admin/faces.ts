import { z } from 'zod'

import { FACE_NAME } from '@/lib/agent/bot-avatars'
import { setTeamFaces, upsertFace } from '@/lib/agent/bot-faces'
import { AppError } from '@/lib/errors'

import type { AdminVars } from '@/routes/admin/auth'
import type { Hono } from 'hono'

const faceBody = z
  .object({
    svg: z.string().min(1).max(200_000).optional(),
    defaultAvailableToAllTeams: z.boolean().optional(),
  })
  .strict()
const teamFacesBody = z
  .object({ availableFaces: z.array(z.string().regex(FACE_NAME)).max(500) })
  .strict()

export function registerAdminFaceRoutes(adminRoutes: Hono<{ Variables: AdminVars }>) {
  // Adds a face, or changes its picture or whether every team can pick it.
  adminRoutes.put('/bot-faces/:name', async (c) => {
    const name = c.req.param('name')
    const body = faceBody.safeParse(await c.req.json().catch(() => null))

    if (!FACE_NAME.test(name) || !body.success)
      throw new AppError(400, 'invalid_request', 'A face name like 31-name, and svg or the flag')
    if (!(await upsertFace(name, body.data)))
      throw new AppError(400, 'invalid_request', 'A new face needs its svg')

    return c.json({ ok: true })
  })

  // Sets the faces a team can pick beyond the ones open to every team.
  adminRoutes.put('/teams/:id/faces', async (c) => {
    const body = teamFacesBody.safeParse(await c.req.json().catch(() => null))

    if (!body.success)
      throw new AppError(400, 'invalid_request', 'availableFaces must be face names')
    if (!(await setTeamFaces(c.req.param('id'), body.data.availableFaces)))
      throw new AppError(404, 'not_found', 'Team not found')

    return c.json({ ok: true })
  })
}
