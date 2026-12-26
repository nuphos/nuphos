import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useByosGcp } from '@/lib/test/doubles/byos-gcp'
import { useModels } from '@/lib/test/doubles/models'

import type { AgentVars } from './shared'
import type { GcpProjectVariables, VerifiedTeamId } from '@/middleware/auth'

const team = new ObjectId()
const binding = new ObjectId()
let tokenError: Error | undefined

useModels({
  teamByosBindings: () => ({
    findOne: async () => ({
      gcpServiceAccounts: [
        {
          id: binding,
          projectId: 'project-a',
          serviceAccountEmail: 'gone@project-a.iam.gserviceaccount.com',
          access: { memberAllowList: ['*'] },
        },
      ],
    }),
  }),
})
useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ gcpServiceAccountIds: [binding.toHexString()] }),
})
useByosGcp({
  getGkeAdminAccess: async () => ({
    clusterName: 'c',
    endpoint: 'https://cluster.example.test',
    caBase64: 'Y2E=',
    adminToken: 'fixture-token',
    expiresAt: new Date(),
  }),
  impersonateSa: async () => ({
    getAccessToken: async () => {
      if (tokenError) throw tokenError

      return { token: 'fixture-token' }
    },
  }),
})

const { projectScoped } = await import('./gcp')
const app = new Hono<{ Variables: AgentVars & GcpProjectVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('teamId', team.toHexString() as VerifiedTeamId)
  c.set('userId', 'member')
  c.set('agent', { userId: 'member', sessionId: 'fixture' } as never)
  await next()
})
app.route('/:projectId', projectScoped.mount())

/** What google-auth-library throws when the connector's service account is gone. */
const impersonationNotFound = () =>
  Object.assign(new Error('NOT_FOUND: unable to impersonate: Requested entity was not found.'), {
    status: 404,
  })

test('a connector service account that is gone is a lasting 409, not a 503 to retry', async () => {
  tokenError = impersonationNotFound()
  const response = await app.request(`/project-a/credentials?serviceAccountId=${binding}`)
  const body = (await response.json()) as { error: { code: string; message: string } }

  expect(response.status).toBe(409)
  expect(body.error.code).toBe('gcp_connector_missing')
  expect(body.error.message).toContain('gone@project-a.iam.gserviceaccount.com')
  expect(body.error.message).toContain('reconnect')
})

test('a missing Token Creator grant is a lasting 409 that says what to grant', async () => {
  tokenError = Object.assign(
    new Error(
      "PERMISSION_DENIED: unable to impersonate: Permission 'iam.serviceAccounts.getAccessToken' denied",
    ),
    { status: 403 },
  )
  const response = await app.request(`/project-a/credentials?serviceAccountId=${binding}`)
  const body = (await response.json()) as { error: { code: string; message: string } }

  expect(response.status).toBe(409)
  expect(body.error.code).toBe('gcp_connector_permission_missing')
  expect(body.error.message).toContain('roles/iam.serviceAccountTokenCreator')
  expect(body.error.message).toContain('gone@project-a.iam.gserviceaccount.com')
  expect(body.error.message).toContain('If you just granted it, wait a couple of minutes')
})

test('any other token failure keeps its answer', async () => {
  tokenError = Object.assign(new Error('UNAVAILABLE: try again'), { status: 429 })

  expect((await app.request(`/project-a/credentials?serviceAccountId=${binding}`)).status).toBe(503)
})

test('a cluster answers a kubeconfig and an exec credential on their own paths', async () => {
  const cluster = `/project-a/clusters/c`
  const query = `?location=us-central1&serviceAccountId=${binding}`

  const kubeconfig = await app.request(`${cluster}/kubeconfig${query}`)
  const credential = await app.request(`${cluster}/exec-credential${query}`)

  expect(kubeconfig.headers.get('content-type')).toContain('application/yaml')
  expect(await kubeconfig.text()).toContain('kind: Config')
  expect(await credential.json()).toMatchObject({ kind: 'ExecCredential' })
})
