import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'

import { cloudflareAccountsRoutes } from './cloudflare-accounts'
import { githubInstallationsRoutes } from './github-installations'
import { gitlabBindingsRoutes } from './gitlab-bindings'
import { hetznerAccountsRoutes } from './hetzner-accounts'
import { linodeAccountsRoutes } from './linode-accounts'
import { tailscaleClientsRoutes } from './tailscale-clients'

import type { TeamAuthVariables } from '@/middleware/auth'

// Every route that acts through a binding must honour its member list. The
// table is read from the routers themselves, so a route added later without
// the check fails here.

const owned = {
  memberAllowList: ['owner'],
  ownerUserId: 'owner',
  updatedAt: new Date(),
  updatedBy: 'owner',
}
let access: typeof owned | undefined
const binding = (fields: Record<string, unknown>) => () =>
  Promise.resolve({ ...fields, ...(access && { access }) } as never)
const hex = new ObjectId().toHexString()

useByosAccount({
  findCloudflareAccount: binding({ accountName: 'c', oauth: {} }),
  findGithubInstallation: binding({ installationId: 7, accountLogin: 'acme' }),
  findGitlabBinding: binding({ label: 'g' }),
  findHetznerAccount: binding({ label: 'h' }),
  findLinodeAccount: binding({ label: 'l' }),
  findTailscaleClient: binding({ label: 't', clientId: 'c' }),
})

const providers = [
  ['Cloudflare', cloudflareAccountsRoutes, ':accountId', 'a'.repeat(32), 'cloudflare_account'],
  ['GitHub', githubInstallationsRoutes, ':installationId', '7', 'github_installation'],
  ['GitLab', gitlabBindingsRoutes, ':bindingId', hex, 'gitlab_binding'],
  ['Hetzner', hetznerAccountsRoutes, ':accountId', hex, 'hetzner_account'],
  ['Linode', linodeAccountsRoutes, ':accountId', hex, 'linode_account'],
  ['Tailscale', tailscaleClientsRoutes, ':clientId', hex, 'tailscale_client'],
] as const

/** An administrator who is not on the binding's member list. */
function app(routes: Hono<{ Variables: TeamAuthVariables }>) {
  const root = new Hono<{ Variables: TeamAuthVariables }>()

  root.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString())
    c.set('userId', 'admin')
    c.set('teamRole', 'ADMINISTRATOR')
    await next()
  })
  root.route('/', routes)

  return root.onError(errorHandler)
}

/** The binding's routes, minus its detail, disconnect and member-list routes. */
function bindingRoutes(routes: Hono<{ Variables: TeamAuthVariables }>, param: string, id: string) {
  const prefix = `/${param}`
  const seen = new Set<string>()

  for (const { method, path } of routes.routes) {
    if (method === 'ALL' || !path.startsWith(`${prefix}/`) || path === `${prefix}/access`) continue
    const concrete = path.replace(prefix, '/' + id).replace(/:[A-Za-z]+/g, '1')

    seen.add(`${method} ${concrete}`)
  }

  return [...seen].map((route) => route.split(' ') as [string, string])
}

const json = { headers: { 'Content-Type': 'application/json' }, body: '{}' }

describe.each(providers)('%s binding routes', (_name, routes, param, id, code) => {
  const table = bindingRoutes(routes, param, id)

  test('include the routes that hand out or use its credential', () => {
    expect(table.length).toBeGreaterThan(0)
  })

  test("refuse an admin another member's private binding on every route", async () => {
    access = owned
    for (const [method, path] of table) {
      const response = await app(routes).request(path, {
        method,
        ...(method !== 'GET' && method !== 'DELETE' && json),
      })

      expect({ route: `${method} ${path}`, status: response.status }).toEqual({
        route: `${method} ${path}`,
        status: 403,
      })
      expect(await response.json()).toMatchObject({ error: { code: `${code}_access_denied` } })
    }
  })

  test('let a binding without a member list stay open to the team', async () => {
    access = undefined
    const [method, path] = table[0] ?? ['GET', '/']
    const response = await app(routes).request(path, { method })

    expect(JSON.stringify(await response.json().catch(() => ({})))).not.toContain(
      `${code}_access_denied`,
    )
  })
})
