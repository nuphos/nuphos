import { describe, expect, test } from 'bun:test'
import { z } from 'zod'

import committed from '@/generated/api/openapi.json'
import { routes } from '@/generated/route-registry'

import { documentedOperation, documentedRoutes, openapiOrder } from './openapi'
import { buildOpenApi } from './openapi-document'

import type { RouteDef } from './types'
import type { ApiOperation, ApiOperations } from '@/lib/api'

const openapi: ApiOperation = {
  tags: ['Boards'],
  summary: 'List boards',
  description: 'List boards.',
  auth: 'bearer',
  responseSchema: z.object({}),
}
const pathSchema = z.object({ boardId: z.string() })

/** The document after replacing one registry entry. */
const documentWith = (id: string, change: Partial<RouteDef>) => {
  const entry = documentedRoutes[id]

  if (!entry) throw new Error(`${id} is not documented`)

  return buildOpenApi({ ...documentedRoutes, [id]: { ...entry, ...change } }, openapiOrder)
}

const pathsOf = (order: string[]) => Object.keys(buildOpenApi(documentedRoutes, order).paths)

describe('OpenAPI document', () => {
  test('is the committed one', () => {
    const document = buildOpenApi(documentedRoutes, openapiOrder)

    expect(JSON.stringify(document)).toBe(JSON.stringify(committed))
  })

  test('takes the method and path of an operation from its registry entry', () => {
    const before = buildOpenApi(documentedRoutes, openapiOrder).paths
    const after = documentWith('plans.list', { method: 'delete', path: '/agent/old-plans' }).paths
    const { '/agent/plans': moved, ...rest } = before

    expect(moved?.get?.operationId).toBe('plans.list')
    expect(after).toEqual({ ...rest, '/agent/old-plans': { delete: moved?.get ?? {} } })
  })

  test('takes the method and path from the generated route files', () => {
    const wrong = openapiOrder.filter((id) => {
      const route = (routes as Readonly<Record<string, RouteDef>>)[id]
      const entry = documentedRoutes[id]

      return !route || entry?.method !== route.method || entry.path !== route.path
    })

    expect({ wrong, count: openapiOrder.length }).toEqual({ wrong: [], count: 49 })
  })

  test('lists operations in the given order', () => {
    expect(pathsOf(['plans.list', 'feedback.create'])).toEqual(['/agent/plans', '/feedback'])
    expect(pathsOf(['feedback.create', 'plans.list'])).toEqual(['/feedback', '/agent/plans'])
  })
})

describe('documentedOperation', () => {
  test('names the operation after the route id', () => {
    const def: RouteDef = { method: 'get', path: '/boards', openapi }

    expect(documentedOperation('boards.list', def)).toEqual({
      ...openapi,
      operationId: 'boards.list',
      method: 'get',
      path: '/boards',
    })
  })

  test.each<[string, RouteDef | undefined]>([
    ['has no openapi part', undefined],
    ['has no openapi part', { method: 'get', path: '/boards' }],
    ['serves all methods', { method: 'all', path: '/boards', openapi }],
    ['OpenAPI cannot express', { method: 'get', path: '/boards/*', openapi }],
    [
      'OpenAPI cannot express',
      { method: 'get', path: '/boards/:id{[0-9]+}', openapi: { ...openapi, pathSchema } },
    ],
    ['missing pathSchema', { method: 'get', path: '/boards/:boardId', openapi }],
    ['missing requestSchema', { method: 'post', path: '/boards', openapi }],
  ])('refuses a route: %s', (message, def) => {
    expect(() => documentedOperation('boards.list', def)).toThrow(message)
  })

  test('an openapi part needs a route in the registry with a single method', () => {
    const unknown = {
      // @ts-expect-error not a route id
      'plans.unknown': openapi,
    } satisfies ApiOperations
    const allMethods = {
      // @ts-expect-error an `all` route
      'teams.grafanaInstances.proxy.any.all': openapi,
    } satisfies ApiOperations

    expect([unknown, allMethods]).toHaveLength(2)
  })
})
