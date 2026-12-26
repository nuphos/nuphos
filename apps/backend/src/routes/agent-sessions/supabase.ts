import { Hono } from 'hono'
import { z } from 'zod'

import { executeSupabaseTool } from '@/lib/byos/supabase'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { requireSupabaseIntegration, requireSupabaseMemberAccess } from '@/middleware/auth'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'
import { createRouter } from '@/routes/registry/router'

import type { SupabaseIntegrationVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'

type AgentSupabaseVars = AgentVars & SupabaseIntegrationVariables

// The only way an agent reaches Supabase: a curated tool allow-list executed
// through Composio, after the binding ACL and the session's selection
// (supabaseIntegrationIds defaults to []). No token leaves the backend.
export const supabaseScoped = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId/supabase-integrations/:integrationId',
  new Hono<{ Variables: AgentSupabaseVars }>(),
)

supabaseScoped.use(requireSupabaseIntegration())
supabaseScoped.use(requireSupabaseMemberAccess())
supabaseScoped.use(async (c, next) => {
  const access = await getAgentCredentialAccess(c.get('agent'), c.get('teamId'))

  if (!access.supabaseIntegrationIds?.includes(c.get('supabaseIntegrationId'))) {
    throw new AppError(
      403,
      'supabase_agent_access_denied',
      'This Supabase account is not selected for this session',
    )
  }
  await next()
})
supabaseScoped.handle(
  'agentSessions.teams.supabaseIntegrations.execute.create',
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
    const binding = c.get('supabaseBinding')
    const body = c.req.valid('json')

    c.header('Cache-Control', 'no-store, private')

    return c.json(
      await executeSupabaseTool(
        binding.composioAccountId,
        binding.composioUserId,
        body.tool,
        body.arguments,
        { writeEnabled: Boolean(binding.writeEnabled) },
      ),
    )
  },
)
