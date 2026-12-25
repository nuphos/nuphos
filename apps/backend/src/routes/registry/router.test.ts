import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { createRouter, relativePath, routeIdOf } from './router'

import type { RouteDef } from './types'
import type { Context, MiddlewareHandler } from 'hono'

const registry: Record<string, RouteDef> = {
  'things.list': { method: 'get', path: '/teams/:teamId/things' },
  'things.update': { method: 'patch', path: '/teams/:teamId/things/:thingId' },
  'things.any': { method: 'all', path: '/teams/:teamId/things/:thingId/proxy' },
  'others.list': { method: 'get', path: '/teams/:teamId/thingsmore' },
  'things.aliased': {
    method: 'get',
    path: '/teams/:teamId/things/old',
    aliases: ['/teams/:teamId/legacy-things'],
  },
}

/* The registry argument is typed loosely, so these tests bypass the id typing on purpose. */
type LooseRouter = {
  use: ((middleware: MiddlewareHandler) => void) &
    ((path: string, middleware: MiddlewareHandler) => void)
  handle: (id: string, ...handlers: unknown[]) => void
  include: (child: unknown) => void
  mount: () => Hono
}

function router(): LooseRouter {
  return createRouter('/teams/:teamId/things', new Hono(), registry) as unknown as LooseRouter
}

function mounted(sub: Hono): Hono {
  return new Hono().route('/teams/:teamId/things', sub)
}

describe('createRouter', () => {
  test('serves each id at the method and path the registry gives it', async () => {
    const r = router()

    r.handle('things.list', (c: Context) => c.text('list'))
    r.handle('things.update', (c: Context) => c.text(`update ${c.req.param('thingId') ?? ''}`))
    const app = mounted(r.mount())

    expect(await (await app.request('/teams/t1/things')).text()).toBe('list')
    expect(await (await app.request('/teams/t1/things/x9', { method: 'PATCH' })).text()).toBe(
      'update x9',
    )
    expect((await app.request('/teams/t1/things/x9')).status).toBe(404)
    expect((await app.request('/teams/t1/things', { method: 'POST' })).status).toBe(404)
  })

  test('runs the middleware passed in front of the handler, in order', async () => {
    const r = router()
    const seen: string[] = []
    const first: MiddlewareHandler = async (_c, next) => {
      seen.push('first')
      await next()
    }
    const second: MiddlewareHandler = async (c) => c.text('stopped', 403)

    r.handle('things.list', first, second, () => {
      seen.push('handler')

      return new Response('reached')
    })
    const response = await mounted(r.mount()).request('/teams/t1/things')

    expect({ status: response.status, seen }).toEqual({ status: 403, seen: ['first'] })
  })

  test('registers the same entries a direct Hono call would', () => {
    const r = router()
    const gate: MiddlewareHandler = async (_c, next) => next()
    const update = () => new Response('update')
    const any = () => new Response('any')

    r.handle('things.update', gate, update)
    r.handle('things.any', any)
    const viaRouter = mounted(r.mount()).routes.map(({ method, path, handler: h }) => ({
      method,
      path,
      h,
    }))
    const direct = new Hono()

    direct.patch('/:thingId', gate, update)
    direct.all('/:thingId/proxy', any)
    const viaHono = mounted(direct).routes.map(({ method, path, handler: h }) => ({
      method,
      path,
      h,
    }))

    expect(viaRouter).toEqual(viaHono)
  })

  test('use() and include() register the same entries, in the same order, as Hono', () => {
    const child = (prefix: '/teams/:teamId/things' | '/teams/:teamId/things/:thingId') =>
      createRouter(prefix, new Hono(), registry) as unknown as LooseRouter
    const before: MiddlewareHandler = async (_c, next) => next()
    const after: MiddlewareHandler = async (_c, next) => next()
    const list = () => new Response('list')
    const update = () => new Response('update')
    const any = () => new Response('any')
    const r = router()
    const same = child('/teams/:teamId/things')
    const nested = child('/teams/:teamId/things/:thingId')

    same.handle('things.update', update)
    nested.use(after)
    nested.handle('things.any', any)
    r.handle('things.list', list)
    r.use(before)
    r.include(same)
    r.include(nested)

    const direct = new Hono()

    direct.get('/', list)
    direct.use('*', before)
    direct.route('/', new Hono().patch('/:thingId', update))
    direct.route('/:thingId', new Hono().use('*', after).all('/proxy', any))
    const entries = (app: Hono) =>
      mounted(app).routes.map(({ method, path, basePath, handler: h }) => ({
        method,
        path,
        basePath,
        h,
      }))

    expect(entries(r.mount())).toEqual(entries(direct))
  })

  test('use() with a path guards that path for every method, served or not, as in Hono', async () => {
    const gate: MiddlewareHandler = async (c) => c.text('gate', 403)
    const list = () => new Response('list')
    const update = () => new Response('update')
    const r = router()

    r.use('/:thingId', gate)
    r.handle('things.list', list)
    r.handle('things.update', update)

    const direct = new Hono()

    direct.use('/:thingId', gate)
    direct.get('/', list)
    direct.patch('/:thingId', update)
    const viaRouter = mounted(r.mount())
    const viaHono = mounted(direct)
    const statuses = (app: Hono) =>
      Promise.all(
        [
          ['GET', ''],
          ['PATCH', '/x'],
          ['POST', '/x'],
          ['PATCH', '/x/y'],
        ].map(async ([method, path]) => {
          const { status } = await app.request(`/teams/t/things${path ?? ''}`, { method })

          return status
        }),
      )

    expect(viaRouter.routes.map(({ method, path }) => `${method} ${path}`)).toEqual(
      viaHono.routes.map(({ method, path }) => `${method} ${path}`),
    )
    expect(await statuses(viaRouter)).toEqual([200, 403, 403, 404])
    expect(await statuses(viaHono)).toEqual([200, 403, 403, 404])
  })

  test('include() refuses a router outside the prefix and closes the one it mounts', () => {
    const r = router()
    const outside = createRouter('/teams/:teamId/thingsmore', new Hono(), registry)
    const nested = createRouter(
      '/teams/:teamId/things/:thingId',
      new Hono(),
      registry,
    ) as unknown as LooseRouter

    expect(() => r.include(outside)).toThrow(
      '/teams/:teamId/thingsmore is not under /teams/:teamId/things',
    )
    r.include(nested)
    expect(() => nested.use(async (_c, next) => next())).toThrow(
      'Middleware is added after the router for /teams/:teamId/things/:thingId was mounted',
    )
    r.mount()
    expect(() => r.include(router())).toThrow(
      '/teams/:teamId/things is included after the router for /teams/:teamId/things was mounted',
    )
  })

  test('tags the endpoint handler with its id and leaves middleware untagged', () => {
    const r = router()
    const gate: MiddlewareHandler = async (_c, next) => next()
    const handler = () => new Response('ok')

    r.handle('things.update', gate, handler)

    expect({ gate: routeIdOf(gate), handler: routeIdOf(handler) }).toEqual({
      gate: undefined,
      handler: 'things.update',
    })
  })

  test('refuses handle() once mounted', () => {
    const r = router()

    r.mount()

    expect(() => r.handle('things.list', () => new Response('late'))).toThrow(
      'things.list is handled after the router for /teams/:teamId/things was mounted',
    )
  })

  test('refuses ids it cannot serve', () => {
    const r = router()
    const ok = () => new Response('ok')

    expect(() => r.handle('nope.list', ok)).toThrow('nope.list is not in the route registry')
    expect(() => r.handle('others.list', ok)).toThrow(
      'others.list (/teams/:teamId/thingsmore) is not under /teams/:teamId/things',
    )
    expect(() => r.handle('things.aliased', ok)).toThrow(
      'things.aliased has aliases, which handle() does not serve',
    )
    expect(() => r.handle('things.list')).toThrow('things.list has no handler')
    r.handle('things.list', ok)
    expect(() => r.handle('things.list', () => new Response('again'))).toThrow(
      'things.list is handled twice',
    )
    expect(() => r.handle('things.update', ok)).toThrow(
      'things.update reuses the handler of things.list',
    )
  })
})

describe('createRouter against the real registry', () => {
  test('admits only ids under its prefix', () => {
    const r = createRouter('/teams/:teamId/instructions', new Hono())

    expect(() =>
      // @ts-expect-error teams.list is served at /teams, outside the prefix.
      r.handle('teams.list', () => new Response('no')),
    ).toThrow('teams.list (/teams) is not under /teams/:teamId/instructions')
    // @ts-expect-error not a route id at all.
    expect(() => r.handle('teams.instructions.nope', () => new Response('no'))).toThrow(
      'teams.instructions.nope is not in the route registry',
    )
  })

  test('includes only routers at or under its prefix', () => {
    const r = createRouter('/teams/:teamId/instructions', new Hono())

    // @ts-expect-error /plans is outside the prefix.
    expect(() => r.include(createRouter('/plans', new Hono()))).toThrow(
      '/plans is not under /teams/:teamId/instructions',
    )
  })

  test('types the path params of the id', () => {
    const r = createRouter('/teams/:teamId/instructions', new Hono())

    r.handle('teams.instructions.update', (c) => c.text(c.req.param('instructionId')))
    // @ts-expect-error the list route has no instructionId param.
    r.handle('teams.instructions.list', (c) => c.text(c.req.param('instructionId')))

    expect(r.mount().routes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'PATCH /:instructionId',
      'GET /',
    ])
  })
})

describe('relativePath', () => {
  test('is the path below the prefix, or the root for the prefix itself', () => {
    expect([
      relativePath('/teams/:teamId/things', '/teams/:teamId/things'),
      relativePath('/teams/:teamId/things', '/teams/:teamId/things/:thingId'),
      relativePath('/teams/:teamId/things', '/teams/:teamId/thingsmore'),
      relativePath('/teams/:teamId/things', '/teams/:teamId'),
    ]).toEqual(['/', '/:thingId', undefined, undefined])
  })
})
