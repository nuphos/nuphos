// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const posthogAppRoutes = {
  'posthogApp.callback.list': { method: 'get', path: "/posthog-app/callback" },
  'posthogApp.clientMetadataJson.list': { method: 'get', path: "/posthog-app/client-metadata.json" },
  'posthogApp.clientMetadata.get': { method: 'get', path: "/posthog-app/client-metadata/:version{[a-f0-9]{12}\\.json}" },
  'posthogApp.clientMetadata.s.get': { method: 'get', path: "/posthog-app/client-metadata/s/:file{[0-9a-f]{1,32}\\.json}" },
} as const satisfies RouteArea
