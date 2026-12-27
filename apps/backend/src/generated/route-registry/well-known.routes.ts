// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const wellKnownRoutes = {
  'wellKnown.jwksJson.list': { method: 'get', path: "/.well-known/jwks.json" },
  'wellKnown.oauthAuthorizationServer.list': { method: 'get', path: "/.well-known/oauth-authorization-server" },
  'wellKnown.oauthProtectedResource.list': { method: 'get', path: "/.well-known/oauth-protected-resource" },
  'wellKnown.oauthProtectedResource.mcp.list': { method: 'get', path: "/.well-known/oauth-protected-resource/mcp" },
  'wellKnown.openidConfiguration.list': { method: 'get', path: "/.well-known/openid-configuration" },
} as const satisfies RouteArea
