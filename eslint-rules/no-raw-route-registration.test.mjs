import { RuleTester } from 'eslint'

import { typedFile, typedSettings } from './fixtures/typed.js'
import rule from './no-raw-route-registration.js'

const ruleTester = new RuleTester(typedSettings)

const HONO = `import { Hono } from 'hono'\n`
const FACTORY = `import { createRouter } from '@/routes/registry/router'\n`
const PARAM = `import type { Hono } from 'hono'\n`

const at = (code) => ({ code, filename: typedFile })
const member = (code, ...names) => ({
  ...at(code),
  errors: names.map((name) => ({ messageId: 'member', data: { name } })),
})
const construct = (code) => ({ ...at(code), errors: [{ messageId: 'construct' }] })

ruleTester.run('no-raw-route-registration', rule, {
  valid: [
    // The registry path, by alias and by a relative import.
    at(`${HONO}${FACTORY}export const r = createRouter('/x', new Hono())`),
    at(`${HONO}${FACTORY}export const r = createRouter('/x', new Hono<{ Variables: { a: 1 } }>())`),
    at(
      `${HONO}import { createRouter as make } from './registry/router'\nexport const r = make('/x', new Hono())`,
    ),
    at(`${HONO}${FACTORY}const r = createRouter('/x', new Hono())\nr.handle('x.get', (c) => c)`),
    // The same names on values that are not a Hono app.
    at(`const m = new Map<string, number>()\nm.get('a')\nm.delete('a')`),
    at(`export const id = (c: { req: { param(n: string): string } }) => c.req.param('id')`),
    at(`export const load = () => fetch('https://example.com')`),
    // A local class that happens to share the name.
    at(`class Hono { get(path: string) { return path } }\nnew Hono().get('/x')`),
    // Reading the table of routes registers nothing.
    at(`${PARAM}export const table = (app: Hono) => app.routes`),
    at(`${PARAM}export const pick = (app: Hono, key: 'get' | 'post') => app[key]`),
  ],
  invalid: [
    member(`${PARAM}export const a = (app: Hono) => app.get('/x', (c) => c)`, 'get'),
    member(`${PARAM}export const a = (app: Hono) => app['post']('/x', (c) => c)`, 'post'),
    member(`${PARAM}export const a = (app: Hono) => app.on(['GET'], '/x', (c) => c)`, 'on'),
    member(`${PARAM}export const a = (app: Hono) => app.route('/x', app)`, 'route'),
    member(`${PARAM}export const a = (app: Hono) => app.request('/x')`, 'request'),
    // Every call of a chain, and a method taken without calling it.
    member(
      `${PARAM}export const a = (app: Hono) => app.get('/x', (c) => c).post('/x', (c) => c)`,
      'get',
      'post',
    ),
    member(`${PARAM}export const a = (app: Hono) => app.use`, 'use'),
    // Through an optional value, a type parameter and a subclass.
    member(`${PARAM}export const a = (app?: Hono) => app?.get('/x', (c) => c)`, 'get'),
    member(`${PARAM}export const a = <T extends Hono>(app: T) => app.get('/x', (c) => c)`, 'get'),
    member(
      `${HONO}class App extends Hono {}\nexport const a = (app: App) => app.get('/x', (c) => c)`,
      'get',
    ),
    construct(`${HONO}export const app = new Hono()`),
    construct(`import { Hono as App } from 'hono'\nexport const app = new App()`),
    construct(`import * as hono from 'hono'\nexport const app = new hono.Hono()`),
    // A function of the same name that is not the registry's.
    construct(
      `${HONO}const createRouter = (p: string, a: Hono) => a\ncreateRouter('/x', new Hono())`,
    ),
    construct(`${HONO}import { createRouter } from './mine'\ncreateRouter('/x', new Hono())`),
  ],
})

console.log('no-raw-route-registration: ok')
