import { AppError } from '@/lib/errors'
import { nextOlder, olderCopies, saveOlder } from '@/lib/older-text'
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
  // What the member wrote before that, which their own app seals (#7151).
  router.handle('teams.encryption.older.list', async (c) =>
    c.json(
      await nextOlder(
        { teamId: c.get('teamId'), userId: c.get('userId') },
        new Set(c.req.queries('skip')),
      ),
    ),
  )
  router.handle('teams.encryption.older.create', async (c) => {
    const body = olderCopies.safeParse(await c.req.json().catch(() => null))

    if (!body.success) throw new AppError(400, 'invalid_request', 'Invalid sealed copies')

    return c.json(await saveOlder({ teamId: c.get('teamId'), userId: c.get('userId') }, body.data))
  })
}
