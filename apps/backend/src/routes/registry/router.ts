import { routes } from '@/generated/route-registry'

import type { RouteDef, RoutePath } from './types'
import type { Hono } from 'hono'
import type { BlankInput, Env, H, Input, MiddlewareHandler } from 'hono/types'

type Registry = typeof routes
type RouteId = keyof Registry

/** Route ids whose path is the prefix itself or lies under it. */
export type RouteIdUnder<P extends RoutePath> = {
  [K in RouteId]: Registry[K]['path'] extends P | `${P}/${string}` ? K : never
}[RouteId]

/** The id's path as the sub-app sees it, relative to where it is mounted. */
export type RelativePath<
  P extends RoutePath,
  Id extends RouteId,
> = Registry[Id]['path'] extends `${P}${infer Rest}` ? (Rest extends '' ? '/' : Rest) : never

/** What `handle()` leaves on the endpoint handler, so a test can find it in `app.routes`. */
export type RouteTag = { readonly routeId: string }

export function routeIdOf(handler: unknown): string | undefined {
  if (typeof handler !== 'function' || !('routeId' in handler)) return undefined

  return typeof handler.routeId === 'string' ? handler.routeId : undefined
}

export type Router<P extends RoutePath, E extends Env> = {
  readonly prefix: P
  /**
   * Runs the middleware for every path under the prefix, served or not, in
   * front of what is registered after it, exactly as Hono's `use('*', …)`.
   */
  use<E1 extends Env = E>(middleware: MiddlewareHandler<E1>): void
  /**
   * The same for one path, relative to the prefix. It runs for every method,
   * including those no route serves, so it is not the same as passing the
   * middleware to the route's `handle()`.
   */
  use<E1 extends Env = E>(path: RoutePath, middleware: MiddlewareHandler<E1>): void
  /**
   * Serves a registry route: the method and path come from the route's id, so
   * the call site names the route instead of restating it. Middleware is passed
   * in front of the handler, exactly as with Hono's own methods, and like them
   * each middleware may declare a narrower environment of its own.
   */
  handle<Id extends RouteIdUnder<P>, I extends Input = BlankInput>(
    id: Id,
    handler: H<E, RelativePath<P, Id>, I>,
  ): void
  handle<
    Id extends RouteIdUnder<P>,
    I extends Input = BlankInput,
    I2 extends Input = I,
    E1 extends Env = E,
  >(
    id: Id,
    m1: H<E1, RelativePath<P, Id>, I>,
    handler: H<E, RelativePath<P, Id>, I2>,
  ): void
  handle<
    Id extends RouteIdUnder<P>,
    I extends Input = BlankInput,
    I2 extends Input = I,
    I3 extends Input = I & I2,
    E1 extends Env = E,
    E2 extends Env = E,
  >(
    id: Id,
    m1: H<E1, RelativePath<P, Id>, I>,
    m2: H<E2, RelativePath<P, Id>, I2>,
    handler: H<E, RelativePath<P, Id>, I3>,
  ): void
  handle<
    Id extends RouteIdUnder<P>,
    I extends Input = BlankInput,
    I2 extends Input = I,
    I3 extends Input = I & I2,
    I4 extends Input = I & I2 & I3,
    E1 extends Env = E,
    E2 extends Env = E,
    E3 extends Env = E,
  >(
    id: Id,
    m1: H<E1, RelativePath<P, Id>, I>,
    m2: H<E2, RelativePath<P, Id>, I2>,
    m3: H<E3, RelativePath<P, Id>, I3>,
    handler: H<E, RelativePath<P, Id>, I4>,
  ): void
  /**
   * Mounts another router here, at its own prefix, which must be this one or
   * lie under it. Its routes take their place in the order at this call.
   */
  include<E1 extends Env>(child: Router<RoutePath & (P | `${P}/${string}`), E1>): void
  /**
   * Returns the sub-app for the parent's `route()`. Hono copies a sub-app's
   * routes when it is mounted, so a later `handle()` would never be served;
   * after this call it throws instead.
   */
  mount(): Hono<E>
}

export function relativePath(prefix: RoutePath, path: RoutePath): RoutePath | undefined {
  if (path === prefix) return '/'

  return path.startsWith(`${prefix}/`) ? (path.slice(prefix.length) as RoutePath) : undefined
}

/**
 * A Hono sub-app that registers its routes by registry id. `prefix` is the
 * full path the parent mounts it at.
 */
export function createRouter<const P extends RoutePath, E extends Env>(
  prefix: P,
  app: Hono<E>,
  registry: Readonly<Record<string, RouteDef>> = routes,
): Router<P, E> {
  let mounted = false
  const handled = new Set<string>()

  function assertOpen(what: string): void {
    if (mounted) throw new Error(`${what} after the router for ${prefix} was mounted`)
  }

  function handle(id: string, ...handlers: H[]): void {
    assertOpen(`${id} is handled`)
    const def = registry[id]

    if (!def) throw new Error(`${id} is not in the route registry`)
    if (def.aliases?.length) throw new Error(`${id} has aliases, which handle() does not serve`)
    const path = relativePath(prefix, def.path)

    if (path === undefined) throw new Error(`${id} (${def.path}) is not under ${prefix}`)
    if (handled.has(id)) throw new Error(`${id} is handled twice`)
    const handler = handlers.at(-1)

    if (!handler) throw new Error(`${id} has no handler`)
    const tagged = routeIdOf(handler)

    if (tagged !== undefined && tagged !== id) {
      throw new Error(`${id} reuses the handler of ${tagged}`)
    }
    handled.add(id)
    Object.assign(handler, { routeId: id } satisfies RouteTag)
    const methods = app as unknown as Record<
      RouteDef['method'],
      (path: string, ...h: H[]) => unknown
    >

    methods[def.method](path, ...handlers)
  }

  return {
    prefix,
    use(...args: [MiddlewareHandler] | [RoutePath, MiddlewareHandler]) {
      assertOpen('Middleware is added')
      if (args.length === 1) app.use('*', args[0])
      else app.use(...args)
    },
    handle,
    include(child) {
      assertOpen(`${child.prefix} is included`)
      const path = relativePath(prefix, child.prefix)

      if (path === undefined) throw new Error(`${child.prefix} is not under ${prefix}`)
      app.route(path, child.mount())
    },
    mount() {
      mounted = true

      return app
    },
  }
}
