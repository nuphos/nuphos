import type { CAPABILITIES } from './capabilities'
import type { RouteIdFormat } from './route-ids'
import type { ApiOperation } from '@/lib/api'
import type { ParamKeys } from 'hono/types'

export type RouteMethod = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'all'

export type RoutePath = `/${string}`

export type RouteDef = {
  readonly method: RouteMethod
  readonly path: RoutePath
  /** Other paths that serve the same handler under the same policy (legacy aliases, second mounts). */
  readonly aliases?: readonly RoutePath[]
  /** Present when the route is in the OpenAPI document; the route id is its operation id. */
  readonly openapi?: ApiOperation
}

export type RouteArea = Readonly<Record<RouteIdFormat, RouteDef>>

export type RouteAccess = 'public' | 'user' | 'member' | 'editor' | 'admin'

/** Credentials other than a browser session; a session is decided by `access` alone. */
export type LimitedCredentialKind = 'personal' | 'agent' | 'run' | 'bot' | 'conversation' | 'panel'

/**
 * `session` and `canonical` are the two ways a conversation token is dispatched today.
 * A capability opens the route only to a token whose limit grants it.
 */
type BuiltInAnswers = readonly ['deny', 'allow', 'session', 'canonical']

/* A tuple, not a union: `Capability` is `never` until the first capability is added. */
export type AgentAnswer = [...BuiltInAnswers, ...typeof CAPABILITIES][number]

/** Routes whose decision depends on the request, not only on method and path. */
export type RefineHookName = 'conversationDispatch' | 'grafanaProxy' | 'mcpTool'

type HasParam<P extends string, K extends string> = P extends unknown
  ? K extends ParamKeys<P>
    ? true
    : false
  : never

/** `K` is a required param of every path in `P`. */
type EveryPathHas<P extends string, K extends string> = false extends HasParam<P, K> ? false : true

export type RouteScope<P extends string> =
  | 'none'
  | 'user'
  | (EveryPathHas<P, 'teamId'> extends true ? 'team' : never)
  | (EveryPathHas<P, 'sessionId'> extends true ? 'conversation' : never)

export type RoutePolicy<P extends string = string> = {
  readonly access: RouteAccess
  /**
   * An upper bound on the limited credentials the route accepts: a kind that
   * is not named here is denied. A write route names every kind (`PolicyFor`).
   * It records what the authentication middleware decides, not checks a handler
   * makes on its own, so an allowed kind may still be refused inside the handler.
   */
  readonly agents?: Readonly<Partial<Record<LimitedCredentialKind, AgentAnswer>>>
  readonly scope: RouteScope<P>
  readonly refine?: RefineHookName
  /** Why a write method is open to a limited credential without a capability. */
  readonly reason?: string
}

export type RoutePaths<D extends RouteDef> =
  D['path'] | (D extends { readonly aliases: readonly (infer A extends RoutePath)[] } ? A : never)

/** A read route may leave a kind out; every other route declares an answer for each. */
type DeclaredFor<M extends RouteMethod> = M extends 'get'
  ? unknown
  : { readonly agents: Readonly<Record<LimitedCredentialKind, AgentAnswer>> }

/** One policy per route of an area, each checked against that route's method and paths. */
export type PolicyFor<R extends RouteArea> = {
  readonly [K in keyof R]: R[K] extends RouteDef
    ? RoutePolicy<RoutePaths<R[K]>> & DeclaredFor<R[K]['method']>
    : never
}
