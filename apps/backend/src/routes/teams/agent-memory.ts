import { z } from 'zod'

import { setTeamAgentMemory } from '@/lib/identity'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'
import { teamJson } from '@/routes/teams/management'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

const schema = z.object({ enabled: z.boolean() }).strict()

/** An administrator turns the team's agent memory off or on (nuphos/nuphos#7802). */
export function registerAgentMemoryRoute(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  createRouter('/teams/:teamId', teamScoped).handle(
    'teams.agentMemory.put',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', schema),
    async (c) =>
      teamJson(c, await setTeamAgentMemory(c.get('teamId'), c.req.valid('json').enabled)),
  )
}
