// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { wellKnownRoutes } from './well-known.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const wellKnownPolicies = {
  'wellKnown.jwksJson.list': { access: 'public', scope: 'none' },
  'wellKnown.oauthAuthorizationServer.list': { access: 'public', scope: 'none' },
  'wellKnown.oauthProtectedResource.list': { access: 'public', scope: 'none' },
  'wellKnown.oauthProtectedResource.mcp.list': { access: 'public', scope: 'none' },
  'wellKnown.openidConfiguration.list': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof wellKnownRoutes>
