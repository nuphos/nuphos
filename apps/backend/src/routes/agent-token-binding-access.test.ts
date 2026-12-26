import { readdirSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'

/**
 * An agent token acts as its person, but whether one of the person's
 * connections is their own or shared with the whole team is the person's to
 * choose, and so is approving or rejecting a permission change. These go
 * through the real app and auth middleware, so a connection kind added later,
 * or a rule that stops matching, fails here.
 */
const USER = '64b5f1c2e4b0a1d2c3e4f5ab'
const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const BINDING = '64b5f1c2e4b0a1d2c3e4f5c1'
const user = { id: USER, email: 'ada@example.com', name: 'Ada' }

const signedIn: Record<string, Record<string, unknown>> = {
  agent: { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } },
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

/** A concrete path for a route the app declares: each `:param` becomes an id. */
const pathOf = (route: string) => route.replace(':teamId', TEAM).replace(/:[A-Za-z]+/gu, BINDING)

/** Every connection's access route, as the app serves it. */
const accessRoutes = [
  ...new Set(
    app.routes
      .filter((r) => /^\/teams\/:teamId\/[^/]+\/:[A-Za-z]+\/(member-)?access$/u.test(r.path))
      .filter((r) => r.method === 'PUT')
      .map((r) => r.path),
  ),
].sort((a, b) => a.localeCompare(b))

const proposals = ['approve', 'reject'].map(
  (action) => `/teams/${TEAM}/permission-grant-proposals/${BINDING}/${action}`,
)

const call = async (method: string, path: string, token: string) => {
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify({ memberAllowList: ['*'] }) }),
  })
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: string } }

  return { status: res.status, code: json.error?.code }
}

const refused = { status: 403, code: 'cli_token_forbidden' }

describe('agent tokens leave a connection’s sharing to its person', () => {
  test('the app serves an access route for every connection kind', () => {
    expect(accessRoutes.length).toBeGreaterThanOrEqual(30)
    expect(accessRoutes).toContain('/teams/:teamId/aws-accounts/:accountId/access')
    expect(accessRoutes).toContain('/teams/:teamId/onprem-clusters/:clusterId/member-access')
  })

  test.each(accessRoutes)('an agent token cannot reach PUT %s', async (route) => {
    expect(await call('PUT', pathOf(route), 'agent')).toEqual(refused)
  })

  test.each(accessRoutes)('an agent token still reaches GET %s', async (route) => {
    expect((await call('GET', pathOf(route), 'agent')).code).not.toBe('cli_token_forbidden')
  })

  test.each(accessRoutes)('a personal token still reaches PUT %s', async (route) => {
    expect((await call('PUT', pathOf(route), 'personal')).code).not.toBe('cli_token_forbidden')
  })
})

describe('agent tokens leave permission changes to their person', () => {
  test.each(proposals)('an agent token cannot reach POST %s', async (path) => {
    expect(await call('POST', path, 'agent')).toEqual(refused)
  })

  test('an agent token still reads a proposal', async () => {
    const path = `/teams/${TEAM}/permission-grant-proposals/${BINDING}`

    expect((await call('GET', path, 'agent')).code).not.toBe('cli_token_forbidden')
  })

  test.each(proposals)('a personal token still reaches POST %s', async (path) => {
    expect((await call('POST', path, 'personal')).code).not.toBe('cli_token_forbidden')
  })
})
