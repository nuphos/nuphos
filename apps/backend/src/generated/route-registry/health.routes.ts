// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const healthRoutes = {
  'health.list': { method: 'get', path: "/health" },
  'health.db.list': { method: 'get', path: "/health/db" },
  'health.ready.list': { method: 'get', path: "/health/ready" },
  'health.redis.list': { method: 'get', path: "/health/redis" },
} as const satisfies RouteArea
