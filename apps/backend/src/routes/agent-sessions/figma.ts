import { Hono } from 'hono'
import { z } from 'zod'

import { executeFigmaTool } from '@/lib/byos/figma'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { requireFigmaIntegration, requireFigmaMemberAccess } from '@/middleware/auth'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'
import { createRouter } from '@/routes/registry/router'

import type { FigmaIntegrationVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'

type AgentFigmaVars = AgentVars & FigmaIntegrationVariables

// The only way an agent reaches Figma: a tool allow-list — reads, plus a file's
// comment thread — executed through Composio, after the binding ACL and the
// session's selection (figmaIntegrationIds defaults to []). No token leaves the
// backend.
export const figmaScoped = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId/figma-integrations/:integrationId',
  new Hono<{ Variables: AgentFigmaVars }>(),
)

figmaScoped.use(requireFigmaIntegration())
figmaScoped.use(requireFigmaMemberAccess())
figmaScoped.use(async (c, next) => {
  const access = await getAgentCredentialAccess(c.get('agent'), c.get('teamId'))

  if (!access.figmaIntegrationIds?.includes(c.get('figmaIntegrationId'))) {
    throw new AppError(
      403,
      'figma_agent_access_denied',
      'This Figma account is not selected for this session',
    )
  }
  await next()
})
figmaScoped.handle(
  'agentSessions.teams.figmaIntegrations.execute.create',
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
    const binding = c.get('figmaBinding')
    const body = c.req.valid('json')

    c.header('Cache-Control', 'no-store, private')

    return c.json(
      await executeFigmaTool(
        binding.composioAccountId,
        binding.composioUserId,
        body.tool,
        body.arguments,
      ),
    )
  },
)
