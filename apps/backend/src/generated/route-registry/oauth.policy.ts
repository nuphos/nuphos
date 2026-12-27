// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { oauthRoutes } from './oauth.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const oauthPolicies = {
  'oauth.authorize.list': { access: 'public', scope: 'none' },
  'oauth.authorize.create': { access: 'public', scope: 'none' },
  'oauth.authorize.email.create': { access: 'public', scope: 'none' },
  'oauth.register.create': { access: 'public', scope: 'none' },
  'oauth.revoke': { access: 'public', scope: 'none' },
  'oauth.tokenExchange': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof oauthRoutes>
