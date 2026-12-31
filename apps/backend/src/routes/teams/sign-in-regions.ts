import { z } from 'zod'

import { config } from '@/config'
import { listSignInRegions } from '@/lib/admin/sign-in-regions'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono, MiddlewareHandler } from 'hono'

const querySchema = z.object({ days: z.coerce.number().int().min(1).max(400).default(90) })

/** The counts cover the whole instance, so only the admin team has them; unset means no team. */
const requireAdminTeam: MiddlewareHandler<{ Variables: TeamAuthVariables }> = async (c, next) => {
  if (!config.admin.teamId || c.get('teamId') !== config.admin.teamId) {
    throw new AppError(403, 'forbidden', 'Only the admin team can read instance-wide analytics')
  }
  await next()
}

/**
 * The same people as `/admin`: administrators of the admin team. It sits under the team because
 * `/admin` takes browser cookies only, and a dashboard panel's script has a token.
 */
export function registerSignInRegionRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  createRouter('/teams/:teamId', teamScoped).handle(
    'teams.signInRegions.list',
    requireTeamRole('ADMINISTRATOR'),
    requireAdminTeam,
    zv('query', querySchema),
    async (c) => c.json({ rows: await listSignInRegions(c.req.valid('query').days) }),
  )
}
