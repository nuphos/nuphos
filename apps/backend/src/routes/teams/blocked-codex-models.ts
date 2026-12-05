import { z } from 'zod'

import { setTeamBlockedCodexModels } from '@/lib/identity'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { teamJson } from '@/routes/teams/management'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

const schema = z.object({ models: z.array(z.string().trim().min(1).max(500)).max(500) }).strict()

/** The Codex models the team's admins keep from its members. */
export function registerBlockedCodexModelsRoutes(
  teamScoped: Hono<{ Variables: TeamAuthVariables }>,
) {
  teamScoped.put(
    '/blocked-codex-models',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', schema),
    async (c) =>
      teamJson(c, await setTeamBlockedCodexModels(c.get('teamId'), c.req.valid('json').models)),
  )
}
