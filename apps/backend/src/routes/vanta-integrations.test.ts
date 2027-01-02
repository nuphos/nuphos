import { expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useModels } from '@/lib/test/doubles/models'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

const TEAM_ID = new ObjectId()
const USER_ID = new ObjectId().toHexString()
const BINDING = {
  id: new ObjectId(),
  label: 'Vanta',
  authType: 'client_credentials' as const,
  clientCredentials: { clientId: 'vci_test', encryptedClientSecret: {} },
}

useModels({
  teamByosBindings: () => ({
    findOne: () => Promise.resolve({ _id: TEAM_ID, vantaIntegrations: [BINDING] }),
  }),
})
useByosSecrets({ decryptVantaSecret: () => 'vcs_test' })

const { vantaIntegrationsRoutes } = await import('./vanta-integrations')

const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError(errorHandler)
app.use(async (c, next) => {
  c.set('teamId', TEAM_ID.toHexString() as VerifiedTeamId)
  c.set('userId', USER_ID)
  c.set('teamRole', 'ADMINISTRATOR')
  await next()
})
app.route('/teams/:teamId/vanta-integrations', vantaIntegrationsRoutes)

const url = `/teams/${TEAM_ID.toHexString()}/vanta-integrations/${BINDING.id.toHexString()}/tests`

test('rejects a status Vanta does not know without calling Vanta', async () => {
  // Vanta mints the token, then refuses the unknown `statusFilter`.
  const vanta = spyOn(globalThis, 'fetch').mockImplementation(((input: string) =>
    Promise.resolve(
      input.includes('/v1/tests')
        ? Response.json({ error: 'validation error' }, { status: 400 })
        : Response.json({ access_token: 'token', expires_in: 3600 }),
    )) as typeof fetch)

  try {
    const res = await app.request(`${url}?status=PASSED`)

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'validation_error' } })
    expect(vanta).not.toHaveBeenCalled()
  } finally {
    vanta.mockRestore()
  }
})
