import type { routes } from '@/generated/route-registry'
import type { z } from 'zod'

export type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete'
export type ApiAuth = 'bearer' | 'none'

/** The `openapi` part of a registry entry. The entry gives the operation id, method and path. */
export type ApiOperation = {
  tags: readonly string[]
  summary: string
  description: string
  auth: ApiAuth
  pathSchema?: z.ZodTypeAny
  querySchema?: z.ZodTypeAny
  requestSchema?: z.ZodTypeAny
  /** Defaults to `application/json`. */
  requestContentType?: 'application/json' | 'application/x-www-form-urlencoded'
  responseSchema: z.ZodTypeAny
  agent?: {
    toolName: string
    readOnly: boolean
    description: string
    inputSchema?: z.AnyZodObject
    requiresNonEmptyPatch?: boolean
  }
}

type Registry = typeof routes

/* An `all` route has no single OpenAPI method. */
type DocumentableRouteId = {
  [K in keyof Registry]: Registry[K]['method'] extends HttpMethod ? K : never
}[keyof Registry]

export type ApiOperations = Readonly<Partial<Record<DocumentableRouteId, ApiOperation>>>
