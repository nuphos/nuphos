import { Hono } from 'hono'
import { z } from 'zod'

import { executeVercelTool } from '@/lib/byos/vercel'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import { requireVercelIntegration, requireVercelMemberAccess } from '@/middleware/auth'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'

import type { VercelIntegrationVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'

type AgentVercelVars = AgentVars & VercelIntegrationVariables

// The only way an agent reaches Vercel: Composio Vercel tools (excluding
// secret-reading, token, and account/integration deletion tools) executed
// through Composio, after the binding ACL and the session's selection
// (vercelIntegrationIds defaults to []). No token leaves the backend.
export const vercelScoped = new Hono<{ Variables: AgentVercelVars }>()

vercelScoped.use('*', requireVercelIntegration())
vercelScoped.use('*', requireVercelMemberAccess())
vercelScoped.use('*', async (c, next) => {
  const access = await getAgentCredentialAccess(c.get('agent'), c.get('teamId'))

  if (!access.vercelIntegrationIds?.includes(c.get('vercelIntegrationId'))) {
    throw new AppError(
      403,
      'vercel_agent_access_denied',
      'This Vercel account is not selected for this session',
    )
  }
  await next()
})
vercelScoped.post(
  '/execute',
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
    const binding = c.get('vercelBinding')
    const body = c.req.valid('json')

    c.header('Cache-Control', 'no-store, private')

    return c.json(
      await executeVercelTool(
        binding.composioAccountId,
        binding.composioUserId,
        body.tool,
        body.arguments,
      ),
    )
  },
)
