// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { wellKnownRoutes } from './well-known.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const wellKnownPolicies = {
  'wellKnown.jwksJson.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'wellKnown.oauthAuthorizationServer.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'wellKnown.oauthProtectedResource.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'wellKnown.oauthProtectedResource.mcp.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'wellKnown.openidConfiguration.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof wellKnownRoutes>
