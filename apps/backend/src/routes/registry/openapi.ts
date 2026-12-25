import { routes } from '@/generated/route-registry'
import { atlasApiOperations } from '@/lib/api'

import type { RouteDef } from './types'
import type { ApiOperation, HttpMethod } from '@/lib/api'

/**
 * The generated registry holds plain data, so the hand-written `openapi` parts,
 * which carry zod schemas, are attached to their entries here.
 */
export const documentedRoutes: Readonly<Record<string, RouteDef>> = Object.fromEntries(
  Object.entries<ApiOperation>(atlasApiOperations).map(([id, openapi]) => [
    id,
    { ...routes[id as keyof typeof atlasApiOperations], openapi },
  ]),
)

/** The document lists operations in this order, not in the registry's. */
export const openapiOrder: readonly string[] = Object.keys(atlasApiOperations)

export type DocumentedOperation = ApiOperation & {
  operationId: string
  method: HttpMethod
  path: string
}

const methodsWithBody = new Set<HttpMethod>(['post', 'patch', 'put'])

/** The entry as an OpenAPI operation; throws when the document could not describe the route. */
export function documentedOperation(id: string, def: RouteDef | undefined): DocumentedOperation {
  if (!def?.openapi) throw new Error(`Route ${id} has no openapi part in the registry`)
  const { method, openapi, path } = def

  if (method === 'all') throw new Error(`Route ${id} serves all methods, which OpenAPI cannot name`)
  if (/[*?{]/u.test(path)) {
    throw new Error(`Route ${id} has a path OpenAPI cannot express: ${path}`)
  }
  if (path.includes('/:') && !openapi.pathSchema) {
    throw new Error(`API operation ${id} is missing pathSchema`)
  }
  if (methodsWithBody.has(method) && !openapi.requestSchema) {
    throw new Error(`API operation ${id} is missing requestSchema`)
  }

  return { ...openapi, operationId: id, method, path }
}
