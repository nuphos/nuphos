// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const personalCredentialsRoutes = {
  'personalCredentials.list': { method: 'get', path: "/personal-credentials" },
  'personalCredentials.delete': { method: 'delete', path: "/personal-credentials/:provider" },
  'personalCredentials.callback.list': { method: 'get', path: "/personal-credentials/:provider/callback" },
  'personalCredentials.complete.create': { method: 'post', path: "/personal-credentials/:provider/complete" },
  'personalCredentials.start.create': { method: 'post', path: "/personal-credentials/:provider/start" },
  'personalCredentials.customMcp.clientMetadataJson.list': { method: 'get', path: "/personal-credentials/custom-mcp/client-metadata.json" },
} as const satisfies RouteArea
