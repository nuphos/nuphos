import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useModels } from '@/lib/test/doubles/models'

import type { VerifiedTeamId } from '@/middleware/auth'
import type { AgentTailscaleVars } from '@/routes/agent-sessions/shared'

const TEAM_ID = new ObjectId()
const USER_ID = new ObjectId().toHexString()
const CLIENT_ID = new ObjectId()

useModels({
  teamByosBindings: () => ({
    findOne: async () => ({
      _id: TEAM_ID,
      tailscaleClients: [
        {
          id: CLIENT_ID,
          label: 'Office',
          clientId: 'oauth-client',
          access: { memberAllowList: ['*'], updatedAt: new Date(), updatedBy: USER_ID },
        },
      ],
    }),
  }),
})

useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ tailscaleClientIds: [CLIENT_ID.toHexString()] }),
})

const { tailscaleScoped } = await import('@/routes/agent-sessions/tailscale')

test('joining the tailnet needs the client to be opted in', async () => {
  const app = new Hono<{ Variables: AgentTailscaleVars }>()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId', TEAM_ID.toHexString() as VerifiedTeamId)
    c.set('userId', USER_ID)
    c.set('agent', { userId: USER_ID, sessionId: 's-1' } as AgentTailscaleVars['agent'])
    await next()
  })
  app.route('/tailscale-clients/:clientId', tailscaleScoped.mount())

  const response = await app.request(
    `/tailscale-clients/${CLIENT_ID.toHexString()}/tailnet-sessions`,
    { method: 'POST' },
  )

  expect(response.status).toBe(403)
  expect(await response.json()).toMatchObject({
    error: { code: 'tailscale_sandbox_access_disabled' },
  })
})
