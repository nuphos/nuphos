import { Hono } from 'hono'

import { readTriggerHistory } from '@/lib/agent/trigger-history'
import { listTriggers } from '@/lib/agent/trigger-service'
import { triggerHistoryResponseSchema } from '@/lib/api/trigger-history'
import { redisEnabled } from '@/lib/redis'
import { requireAuth } from '@/middleware/auth'
import { registerTriggerItemRoutes } from '@/routes/agent-triggers/items'
import { triggerActor } from '@/routes/agent-triggers/shared'
import { createRouter } from '@/routes/registry/router'

import type { AuthVariables } from '@/middleware/auth'
import type { TriggersArea } from '@/routes/agent-triggers/items'
import type { Router } from '@/routes/registry/router'

export { jsonObjectBody } from '@/routes/agent-triggers/shared'

// Thin HTTP shells over lib/agent/trigger-service.ts — the service owns
// validation, secrets, scheduling, rollback, and quota so the agent tools and
// automation callers behave identically to this UI-facing surface.
function registerTriggerRoutes(
  router: Router<'/agent/triggers' | '/teams/:teamId/agent-triggers', { Variables: AuthVariables }>,
  area: TriggersArea,
): void {
  router.use(async (c, next) => {
    // The canonical router is mounted both at /agent/triggers (ordinary user
    // sessions) and /teams/:teamId/agent-triggers (already authenticated by the
    // team router, including conversation principals).
    if (c.get('userId')) return next()

    return requireAuth(c, next)
  })

  // Scheduler status — UI uses this to warn users that creating a cron trigger
  // won't auto-fire when Redis isn't configured (no BullMQ backing store).
  // Webhook triggers are unaffected.
  router.handle(`${area}.schedulerStatus.list`, async (c) => {
    return c.json({ cronEnabled: redisEnabled() })
  })

  // List triggers
  router.handle(`${area}.list`, async (c) => {
    const actor = await triggerActor(c, c.req.query('teamId'))

    return c.json(await listTriggers(actor, c.req.query('targetSessionId')))
  })

  // Who created, changed or deleted each Trigger (#3755). Before the item routes, which would
  // read `history` as a Trigger id.
  router.handle(
    area === 'agent.triggers' ? 'agent.triggerHistory.list' : 'teams.agentTriggers.history.list',
    async (c) => {
      const actor = await triggerActor(c, c.req.query('teamId'))

      return c.json(
        triggerHistoryResponseSchema.parse({
          changes: await readTriggerHistory(actor, c.req.query('triggerId')),
        }),
      )
    },
  )

  registerTriggerItemRoutes(router, area)
}

const router = createRouter('/agent/triggers', new Hono<{ Variables: AuthVariables }>())

registerTriggerRoutes(router, 'agent.triggers')

export const agentTriggersRoutes = router.mount()

const teamRouter = createRouter(
  '/teams/:teamId/agent-triggers',
  new Hono<{ Variables: AuthVariables }>(),
)

registerTriggerRoutes(teamRouter, 'teams.agentTriggers')

export const teamAgentTriggersRoutes = teamRouter.mount()
