import { z } from 'zod'

import { nudge } from '@/lib/agent/sign-in-request'
import { settleSignInRequests } from '@/lib/agent/sign-in-settle'
import { requireLoginInstance } from '@/lib/claude-code-preview/runtime-login'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import { requireLoginRole } from './runtime-login'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

const body = z.object({ sessionId: z.string().min(1).max(128) }).strict()

/** Asking whoever can sign a conversation's agent in: the people who can act, never the requester. */
export function registerSignInRequestRoutes(teamScoped: Hono<{ Variables: TeamAuthVariables }>) {
  const router = createRouter('/teams/:teamId', teamScoped)

  router.handle('teams.agentRuntimes.signInRequests.create', zv('json', body), async (c) =>
    c.json(
      await nudge(
        'signInRequest',
        {
          teamId: c.get('teamId'),
          runtimeId: c.req.param('runtimeId'),
          sessionId: c.req.valid('json').sessionId,
          requesterId: c.get('userId'),
        },
        c.get('teamRole'),
      ),
    ),
  )
  // A computer's agent signed in through its own CLI: no runtime sign-in saw it connect.
  router.handle('teams.agentRuntimes.signInRequests.delete', requireLoginRole, async (c) => {
    await requireLoginInstance(c.get('teamId'), c.req.param('runtimeId'), c.get('userId'))
    await settleSignInRequests(c.get('teamId'), c.req.param('runtimeId'))

    return c.body(null, 204)
  })
}
