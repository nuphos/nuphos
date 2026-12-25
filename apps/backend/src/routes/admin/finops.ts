import { resolveFinopsRange, recentMonthKeys } from '@/lib/agent/finops-range'
import {
  getFinopsSummary,
  getFinopsTeamUsers,
  getFinopsUserSessions,
} from '@/lib/agent/finops-usage'
import { AppError } from '@/lib/errors'

import type { FinopsRange } from '@/lib/agent/finops-range'
import type { AdminRouter } from '@/routes/admin/auth'
import type { Context } from 'hono'

// The team drill-down uses '-' for the no-team bucket: an empty path segment
// would collapse the route, and no real team id is a single dash.
const NO_TEAM_SEGMENT = '-'

function teamIdFromParam(value: string): string {
  return value === NO_TEAM_SEGMENT ? '' : value
}

// An unrecognised range is a 400, never a silent fallback: answering a
// different window than the caller asked for would look like real data.
function rangeFromQuery(c: Context): FinopsRange {
  const range = resolveFinopsRange(c.req.query('range'))

  if (!range) throw new AppError(400, 'bad_request', 'Unknown range')

  return range
}

export function registerAdminFinopsRoutes(router: AdminRouter) {
  router.handle('admin.finops.summary.list', async (c) => {
    const summary = await getFinopsSummary(rangeFromQuery(c))

    return c.json({ ...summary, months: recentMonthKeys() })
  })

  router.handle('admin.finops.teams.users.list', async (c) => {
    return c.json(
      await getFinopsTeamUsers(teamIdFromParam(c.req.param('teamId')), rangeFromQuery(c)),
    )
  })

  router.handle('admin.finops.teams.users.sessions.list', async (c) => {
    const userId = c.req.param('userId')

    if (!userId) throw new AppError(400, 'bad_request', 'userId is required')

    return c.json(
      await getFinopsUserSessions(
        teamIdFromParam(c.req.param('teamId')),
        userId,
        rangeFromQuery(c),
      ),
    )
  })
}
