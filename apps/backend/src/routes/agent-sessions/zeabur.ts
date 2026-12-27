import { Hono } from 'hono'

import { agentSubjectId } from '@/lib/agents/identity'
import { canMintCredentials } from '@/lib/byos/credential-role'
import { decryptZeaburToken } from '@/lib/byos/secrets'
import { listZeaburProjects, listZeaburServers } from '@/lib/byos/zeabur'
import { AppError } from '@/lib/errors'
import { requireZeaburProvider } from '@/middleware/auth'
import { agentPrincipals, getAgentCredentialAccess } from '@/routes/agent-sessions/shared'
import { createRouter } from '@/routes/registry/router'

import type { AgentZeaburVars } from '@/routes/agent-sessions/shared'
import type { Context, MiddlewareHandler } from 'hono'

export const zeaburScoped = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId/zeabur-providers/:zeaburId',
  new Hono<{ Variables: AgentZeaburVars }>(),
)

zeaburScoped.use(requireZeaburProvider())
zeaburScoped.use(requireSelectedZeaburAgentCredential())

zeaburScoped.handle('agentSessions.teams.zeaburProviders.credentials.list', async (c) => {
  const agent = c.get('agent')

  c.header('X-Atlas-Agent', agentSubjectId(agent))
  c.header('Cache-Control', 'no-store')
  c.header('Pragma', 'no-cache')

  return c.json({
    zeaburId: c.get('zeaburId'),
    kind: c.get('zeaburKind'),
    name: c.get('zeaburName'),
    token: decryptZeaburToken(c.get('zeaburEncryptedToken')),
    authType: 'personal_access_token',
  })
})

function handle(c: Context<{ Variables: AgentZeaburVars }>) {
  return {
    token: decryptZeaburToken(c.get('zeaburEncryptedToken')),
    zeaburId: c.get('zeaburId'),
    kind: c.get('zeaburKind'),
  }
}

zeaburScoped.handle('agentSessions.teams.zeaburProviders.projects.list', async (c) => {
  const projects = await listZeaburProjects(handle(c))

  return c.json({ projects })
})

zeaburScoped.handle('agentSessions.teams.zeaburProviders.servers.list', async (c) => {
  const servers = await listZeaburServers(handle(c))

  return c.json({ servers })
})

function requireSelectedZeaburAgentCredential(): MiddlewareHandler<{ Variables: AgentZeaburVars }> {
  return async (c, next) => {
    const agent = c.get('agent')
    const teamId = c.get('teamId')
    const credentialAccess = await getAgentCredentialAccess(agent, teamId)
    const selectedZeaburIds = credentialAccess.zeaburIds

    if (selectedZeaburIds.length === 0) {
      throw new AppError(
        403,
        'zeabur_provider_agent_access_denied',
        'This agent session has no selected Zeabur providers',
      )
    }

    const zeaburId = c.get('zeaburId')

    if (!selectedZeaburIds.includes(zeaburId)) {
      throw new AppError(
        403,
        'zeabur_provider_agent_access_denied',
        'This Zeabur provider is not enabled for this agent session',
      )
    }
    // Credential use is editor-level; connector management remains administrator-only.
    if (!(await canMintCredentials(teamId, agentPrincipals(c)))) {
      throw new AppError(403, 'forbidden', 'Requires one of: ADMINISTRATOR, EDITOR')
    }
    await next()
  }
}
