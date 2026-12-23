import { readdirSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'

/**
 * An agent token or an agent run acts as its person but may not hand out new
 * access: a shell on one of the team's cloud instances, or a new connection
 * token for an on-prem cluster. These go through the real app and auth
 * middleware, so a route that moves or a rule that stops matching fails here.
 */
const USER = '64b5f1c2e4b0a1d2c3e4f5ab'
const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const user = { id: USER, email: 'ada@example.com', name: 'Ada' }

const signedIn: Record<string, Record<string, unknown>> = {
  agent: { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } },
  run: { agentRun: true },
  personal: { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } },
}

useDb({
  db: (() => ({
    collection: () => ({ findOne: () => Promise.resolve(null) }),
  })) as unknown as typeof dbActual.db,
})
useIdentity({
  authenticateToken: (token: string) =>
    Promise.resolve(token in signedIn ? { user, ...signedIn[token] } : null),
  getTeamMembership: () => Promise.resolve(null),
})

for (const file of readdirSync(new URL('../lib/test/doubles', import.meta.url))) {
  await import(`@/lib/test/doubles/${file}`)
}

const { app } = await import('@/index-app')

const routeKeys = new Set(app.routes.map((r) => `${r.method} ${r.path}`))

/** [route as the app declares it, a path it matches] */
const handingOut: [string, string][] = [
  [
    'POST /teams/:teamId/aws-accounts/:accountId/ec2-instances/:instanceId/ssh-access',
    `/teams/${TEAM}/aws-accounts/123456789012/ec2-instances/i-0abc/ssh-access`,
  ],
  [
    'POST /teams/:teamId/aws-accounts/:accountId/lightsail-instances/:name/ssh-access',
    `/teams/${TEAM}/aws-accounts/123456789012/lightsail-instances/web-1/ssh-access`,
  ],
  [
    'POST /teams/:teamId/gcp-projects/:projectId/gce-instances/:name/ssh-access',
    `/teams/${TEAM}/gcp-projects/demo/gce-instances/vm-1/ssh-access`,
  ],
  [
    'POST /teams/:teamId/onprem-clusters/:clusterId/rotate-token',
    `/teams/${TEAM}/onprem-clusters/64b5f1c2e4b0a1d2c3e4f5c1/rotate-token`,
  ],
]
/** Looking and operating stay open to them. */
const open: [string, string][] = [
  [
    'GET /teams/:teamId/aws-accounts/:accountId/ec2-instances',
    `/teams/${TEAM}/aws-accounts/123456789012/ec2-instances`,
  ],
  [
    'GET /teams/:teamId/aws-accounts/:accountId/lightsail-instances',
    `/teams/${TEAM}/aws-accounts/123456789012/lightsail-instances`,
  ],
  [
    'POST /teams/:teamId/aws-accounts/:accountId/lightsail-instances/:name/reboot',
    `/teams/${TEAM}/aws-accounts/123456789012/lightsail-instances/web-1/reboot`,
  ],
  [
    'GET /teams/:teamId/gcp-projects/:projectId/gce-instances',
    `/teams/${TEAM}/gcp-projects/demo/gce-instances`,
  ],
  [
    'GET /teams/:teamId/onprem-clusters/:clusterId/connection',
    `/teams/${TEAM}/onprem-clusters/64b5f1c2e4b0a1d2c3e4f5c1/connection`,
  ],
]

const call = async (key: string, path: string, token: string) => {
  const method = key.split(' ')[0]
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(method === 'GET' ? {} : { body: '{}' }),
  })
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string } }

  return { status: res.status, code: json.error?.code }
}

const refused = { status: 403, code: 'cli_token_forbidden' }

describe('agent tokens and runs do not hand out access to instances or clusters', () => {
  test.each([...handingOut, ...open])('the app serves %s', (key) => {
    expect(routeKeys.has(key)).toBe(true)
  })

  for (const token of ['agent', 'run']) {
    test.each(handingOut)(`${token}: %s is refused`, async (key, path) => {
      expect(await call(key, path, token)).toEqual(refused)
    })

    test.each(open)(`${token}: %s stays open`, async (key, path) => {
      expect((await call(key, path, token)).code).not.toBe('cli_token_forbidden')
    })
  }

  test.each(handingOut)('a personal token still reaches %s', async (key, path) => {
    expect((await call(key, path, 'personal')).code).not.toBe('cli_token_forbidden')
  })
})
