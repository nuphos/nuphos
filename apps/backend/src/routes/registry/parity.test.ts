import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

import { atlasApiOperations } from '@/lib/api'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import declared from '@/routes/route-access.json'

import { ALL_METHOD_ACCESS, OWN_AUTH, currentAgentAnswers, ownAuthOf } from './current-policy'
import { buildRegistry, renderRegistry } from './generate'

import type { RouteAccess } from './types'

/*
 * The generated registry lists every served route once, and each policy says
 * what the access code in use today decides for it. A route added, removed or
 * re-gated without regenerating fails here.
 */

const none = () => Promise.resolve(null)

useDb({ db: () => ({ collection: () => ({ findOne: none }) }) })
useIdentity({ authenticateToken: none, getTeamMembership: none })

// Route modules capture their middleware when they load, so load every double first.
for (const file of readdirSync(new URL('../../lib/test/doubles', import.meta.url))) {
  await import(`@/lib/test/doubles/${file}`)
}

const { app } = await import('@/index-app')

/*
 * `use()` middleware is listed as method ALL too. Middleware takes `(c, next)`;
 * an endpoint registered with `all()` takes `(c)`.
 */
const isEndpoint = (route: (typeof app.routes)[number]) =>
  route.method !== 'ALL' || route.handler.length === 1

const served = [
  ...new Map(
    app.routes
      .filter(isEndpoint)
      .map((route) => [
        `${route.method} ${route.path}`,
        { method: route.method, path: route.path },
      ]),
  ).values(),
]
const built = buildRegistry(served, declared as Record<string, RouteAccess>, atlasApiOperations)
const files = renderRegistry(built)
const dir = new URL('../../generated/route-registry/', import.meta.url)

if (process.env.ROUTE_REGISTRY_WRITE === '1') {
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of files) writeFileSync(new URL(name, dir), content)
}

const { policies, routes } = await import('@/generated/route-registry')

type Policy = {
  access: RouteAccess
  scope: string
  agents?: Record<string, string>
  refine?: string
}
const policyMap = policies as unknown as Record<string, Policy>
const routeMap = routes as unknown as Record<string, { method: string; path: string }>

describe('generated route registry', () => {
  test('is up to date with the served routes and the access code', () => {
    const stale = [...files]
      .filter(([name, content]) => {
        const file = new URL(name, dir)

        return !existsSync(file) || readFileSync(file, 'utf8') !== content
      })
      .map(([name]) => name)
    const extra = readdirSync(dir).filter((name) => !files.has(name))

    expect({ stale, extra }).toEqual({ stale: [], extra: [] })
  })

  test('declares every served route once, and nothing else', () => {
    const declaredRoutes = Object.values(routeMap)
      .map((route) => `${route.method.toUpperCase()} ${route.path}`)
      .sort((a, b) => a.localeCompare(b))
    const servedRoutes = served
      .map((route) => `${route.method} ${route.path}`)
      .sort((a, b) => a.localeCompare(b))

    expect(declaredRoutes).toEqual(servedRoutes)
  })

  test('every route has exactly one policy', () => {
    expect(Object.keys(policyMap).sort((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(routeMap).sort((a, b) => a.localeCompare(b)),
    )
  })

  test('access matches route-access.json', () => {
    const table = declared as Record<string, RouteAccess>
    const mismatched = Object.entries(routeMap)
      .map(([id, route]) => ({
        id,
        declared:
          route.method === 'all'
            ? ALL_METHOD_ACCESS[route.path]?.access
            : table[`${route.method.toUpperCase()} ${route.path}`],
        policy: policyMap[id]?.access,
      }))
      .filter((row) => row.declared !== row.policy)

    expect(mismatched).toEqual([])
  })

  test('routes that authenticate on their own carry their refine hook', () => {
    // Every OWN_AUTH router still serves a route.
    expect(
      Object.keys(OWN_AUTH).filter(
        (prefix) =>
          !Object.values(routeMap).some((route) => ownAuthOf(route.path) === OWN_AUTH[prefix]),
      ),
    ).toEqual([])

    const missing = Object.entries(routeMap)
      .filter(([id, route]) => {
        const own = ownAuthOf(route.path)

        return own !== undefined && policyMap[id]?.refine !== own.refine
      })
      .map(([id]) => id)
    const covered = Object.values(routeMap).filter((route) => ownAuthOf(route.path)).length

    expect({ missing, covered: covered > 0 }).toEqual({ missing: [], covered: true })
  })

  test('every all-method entry is a served endpoint with its refine hook', () => {
    const servedAll = new Set(
      served.filter((route) => route.method === 'ALL').map((route) => route.path),
    )
    const refines = Object.fromEntries(
      Object.entries(routeMap)
        .filter(([, route]) => route.method === 'all')
        .map(([id, route]) => [route.path, policyMap[id]?.refine]),
    )

    expect(Object.keys(ALL_METHOD_ACCESS).filter((path) => !servedAll.has(path))).toEqual([])
    expect(refines).toEqual(
      Object.fromEntries(
        Object.entries(ALL_METHOD_ACCESS).map(([path, entry]) => [path, entry.refine]),
      ),
    )
  })

  test('agent answers match what the access functions decide today', () => {
    const mismatched = Object.entries(routeMap)
      .map(([id, route]) => {
        const live = Object.fromEntries(
          Object.entries(currentAgentAnswers(route.method, route.path)).filter(
            ([, answer]) => answer !== 'deny',
          ),
        )

        return { id, live, policy: policyMap[id]?.agents ?? {} }
      })
      .filter((row) => JSON.stringify(row.live) !== JSON.stringify(row.policy))

    expect(mismatched).toEqual([])
  })

  test('published OpenAPI operations keep their operation id', () => {
    const missing = atlasApiOperations
      .filter((op) => {
        const route = routeMap[op.operationId]

        return route?.path !== op.path.replace(/\{([^{}]+)\}/gu, ':$1')
      })
      .map((op) => op.operationId)

    expect(missing).toEqual([])
  })
})
