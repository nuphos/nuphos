// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const plansRoutes = {
  'plans.list': { method: 'get', path: "/agent/plans" },
  'plans.get': { method: 'get', path: "/agent/plans/:planId" },
} as const satisfies RouteArea
