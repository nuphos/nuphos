import { describe, expect, test } from 'bun:test'

import '@/lib/test/doubles/db'

import { Hono } from 'hono'

import { routes } from '@/generated/route-registry'
import { isStepUpRequest } from '@/lib/identity/step-up'
import routeAccess from '@/routes/route-access.json'

import type { RouteArea } from '@/routes/registry/types'

// Run with: cd apps/backend && bun test src/lib/identity/step-up.test.ts

// Loaded here, not imported above: CI gives a suite that loads the app this way its own process.
const { app } = await import('@/index-app')

const SENSITIVE = [
  'POST /teams/:teamId/aws-accounts',
  'POST /teams/:teamId/gcp-projects',
  'POST /teams/:teamId/cloudflare-accounts/start-oauth',
  'PATCH /teams/:teamId/betterstack-integrations/:integrationId',
  'POST /teams/:teamId/mcp-servers',
  'POST /teams/:teamId/mcp-servers/:id/oauth/start',
  'POST /teams/:teamId/monid-integrations',
  'PUT /teams/:teamId/lark-installations',
  'PUT /teams/:teamId/telegram',
  'PUT /whatsapp',
  'PUT /agent/devices/:deviceId/agents/custom',
  'POST /teams/:teamId/slack-installations/start-oauth',
  'POST /teams/:teamId/discord-installations/start-oauth',
  'PUT /teams/:teamId/instabox-accounts/:accountId/key',
  'PUT /teams/:teamId/onprem-clusters/:clusterId/kubeconfig',
  'POST /teams/:teamId/onprem-clusters/:clusterId/rotate-token',
  'PUT /teams/:teamId/cloudflare-accounts/:accountId/r2/s3-credentials',
  'PUT /teams/:teamId/tailscale-clients/:clientId/sandbox-access',
  'PATCH /teams/:teamId/mcp-servers/:id',
  'PUT /teams/:teamId/google-oauth-client',
  'POST /teams/:teamId/connector-oauth/:state/complete',
  'POST /personal-credentials/:provider/start',
  'POST /personal-credentials/:provider/complete',
  'POST /auth/cli-tokens',
  'POST /auth/device/approve',
  'POST /agent/devices/join-tokens',
  'DELETE /teams/:teamId',
  'PATCH /teams/:teamId/members/:memberId',
  'POST /teams/:teamId/transfer-ownership',
  'POST /auth/account-deletion',
  'POST /teams/:teamId/invitations',
  'PUT /teams/:teamId/allowed-email-domains',
  'POST /vault/devices/:id/approve',
  'POST /teams/:teamId/vault/team-key/recipients/:id/approve',
  'PUT /teams/:teamId/vault/team-key/recovery',
]

const ORDINARY = [
  'GET /teams/:teamId/aws-accounts',
  'DELETE /teams/:teamId/aws-accounts/:accountId',
  'DELETE /teams/:teamId/mcp-servers/:id',
  'PATCH /teams/:teamId',
  'GET /auth/cli-tokens',
  'DELETE /auth/cli-tokens/:id',
  'POST /auth/mfa/reauth',
  'POST /auth/mfa/totp/setup',
  'DELETE /teams/:teamId/members/:memberId',
  'DELETE /teams/:teamId/invitations/:invitationId',
  'POST /teams/:teamId/invitations/:invitationId/resend',
  'POST /vault/devices',
  'DELETE /vault/devices/:id',
  'POST /teams/:teamId/vault/team-key/recipients',
  'DELETE /teams/:teamId/vault/team-key/recipients/:id',
  'POST /teams/:teamId/vault/team-key/recovery/verify',
]

const ID = '64b7f0c2a1b2c3d4e5f60718'
const SAMPLES = [ID, '01234567-89ab-cdef-0123-456789abcdef', '0a.json', '0123456789ab.json']

/** A path the route matches: each param filled with a value its pattern takes. */
const concrete = (path: string) =>
  path
    .split('/')
    .map((part) => {
      const pattern = /^:\w+(?:\{(.+)\})?\??$/.exec(part)

      if (part === '*') return 'x'
      if (!pattern) return part
      const accepts = new RegExp(`^(?:${pattern[1] ?? '.+'})$`)

      return SAMPLES.find((value) => accepts.test(value)) ?? ID
    })
    .join('/')

/** The served routes in serving order, each answering only whether it asks. */
const answering = new Hono()

for (const { method, path } of app.routes) {
  answering.on(method, path, async (c, next) => {
    // Middleware registers for every method and goes on to the route.
    if (method === 'ALL' && !path.includes('/proxy/')) return next()

    return c.json(isStepUpRequest(c))
  })
}

const asks = async (key: string) => {
  const [method, path] = key.split(' ') as [string, string]
  const response = await answering.request(concrete(path), {
    method: method === 'ALL' ? 'POST' : method,
  })

  expect(response.status).toBe(200)

  return (await response.json()) as boolean
}

const endpoints = Object.values(routes as RouteArea).flatMap(({ method, path, aliases = [] }) =>
  [path, ...aliases].map((served) => `${method.toUpperCase()} ${served}`),
)

describe('step-up', () => {
  test.each(SENSITIVE)('%s needs a recent check', async (key) => {
    expect(Object.keys(routeAccess)).toContain(key)
    expect(await asks(key)).toBe(true)
  })

  test.each(ORDINARY)('%s does not', async (key) => {
    expect(await asks(key)).toBe(false)
  })

  test('no read anywhere needs one', async () => {
    const reads = Object.keys(routeAccess).filter((key) => key.startsWith('GET '))
    const asked = await Promise.all(reads.map(async (key) => ((await asks(key)) ? [key] : [])))

    expect(asked.flat()).toEqual([])
  })

  test('connecting or changing a connector needs one, trying its connection does not', async () => {
    const connector = /^(?:POST|PUT|PATCH) (\/teams\/:teamId\/[\w-]+)(?:\/(?!test$)[^/]+)?$/
    const asked = await Promise.all(
      endpoints.map(async (key) => {
        const root = connector.exec(key)?.[1]

        return root ? { key, root, asks: await asks(key) } : undefined
      }),
    )
    const writes = asked.filter((entry) => entry !== undefined)
    // A connector is a collection that asks when something is added to it.
    const roots = new Set(
      writes
        .filter(({ key, root, asks }) => asks && key === `POST ${root}`)
        .map(({ root }) => root),
    )

    expect(roots.size).toBeGreaterThan(20)
    expect(writes.filter(({ root, asks }) => roots.has(root) && !asks)).toEqual([])
  })
})
