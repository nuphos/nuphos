import { enableTeamEncryption } from '@/lib/team-encryption'
import { requireTeamRole } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'
import { teamJson } from '@/routes/teams/management'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

/** Turns end-to-end encryption on (#7147); the team's `capabilities` say what that turns off. */
export function registerTeamEncryptionRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  const router = createRouter('/teams/:teamId', teamScoped)

  router.handle('teams.encryption.create', requireTeamRole('ADMINISTRATOR'), async (c) =>
    teamJson(c, await enableTeamEncryption(c.get('teamId'))),
  )
}
