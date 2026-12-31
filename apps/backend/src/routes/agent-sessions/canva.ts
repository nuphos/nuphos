import { Hono } from 'hono'
import { z } from 'zod'

import { executeCanvaTool } from '@/lib/byos/canva'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { requireCanvaIntegration, requireCanvaMemberAccess } from '@/middleware/auth'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'
import { createRouter } from '@/routes/registry/router'

import type { CanvaIntegrationVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'

type AgentCanvaVars = AgentVars & CanvaIntegrationVariables

// The only way an agent reaches Canva: any Canva tool, executed in a Composio session
// after the binding ACL and the session's selection
// (canvaIntegrationIds defaults to []). No token leaves the backend.
export const canvaScoped = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId/canva-integrations/:integrationId',
  new Hono<{ Variables: AgentCanvaVars }>(),
)

canvaScoped.use(requireCanvaIntegration())
canvaScoped.use(requireCanvaMemberAccess())
canvaScoped.use(async (c, next) => {
  const access = await getAgentCredentialAccess(c.get('agent'), c.get('teamId'))

  if (!access.canvaIntegrationIds?.includes(c.get('canvaIntegrationId'))) {
    throw new AppError(
      403,
      'canva_agent_access_denied',
      'This Canva account is not selected for this session',
    )
  }
  await next()
})
canvaScoped.handle(
  'agentSessions.teams.canvaIntegrations.execute.create',
  zv(
    'json',
    z
      .object({
        tool: z.string().max(100),
        arguments: z.record(z.string(), z.unknown()).default({}),
      })
      .strict(),
  ),
  async (c) => {
    const binding = c.get('canvaBinding')
    const body = c.req.valid('json')

    c.header('Cache-Control', 'no-store, private')

    return c.json(
      await executeCanvaTool(
        binding.composioAccountId,
        binding.composioUserId,
        body.tool,
        body.arguments,
      ),
    )
  },
)
