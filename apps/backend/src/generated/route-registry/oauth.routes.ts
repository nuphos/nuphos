// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const oauthRoutes = {
  'oauth.authorize.list': { method: 'get', path: "/oauth/authorize" },
  'oauth.authorize.create': { method: 'post', path: "/oauth/authorize" },
  'oauth.authorize.email.create': { method: 'post', path: "/oauth/authorize/email" },
  'oauth.register.create': { method: 'post', path: "/oauth/register" },
  'oauth.revoke': { method: 'post', path: "/oauth/revoke" },
  'oauth.tokenExchange': { method: 'post', path: "/oauth/token" },
} as const satisfies RouteArea
