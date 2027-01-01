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

/** The counts cover the whole instance, so only one configured team has them; unset means none. */
const requireRegionsTeam: MiddlewareHandler<{ Variables: TeamAuthVariables }> = async (c, next) => {
  if (!config.signInRegionsTeamId || c.get('teamId') !== config.signInRegionsTeamId) {
    throw new AppError(403, 'forbidden', 'This team cannot read sign-in regions')
  }
  await next()
}

/**
 * Administrators of the configured team, which gets no `/admin` access from it. It sits under the
 * team because a dashboard panel's script has a team token.
 */
export function registerSignInRegionRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  createRouter('/teams/:teamId', teamScoped).handle(
    'teams.signInRegions.list',
    requireTeamRole('ADMINISTRATOR'),
    requireRegionsTeam,
    zv('query', querySchema),
    async (c) => c.json({ rows: await listSignInRegions(c.req.valid('query').days) }),
  )
}
