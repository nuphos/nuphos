// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const canvaAppRoutes = {
  'canvaApp.setup.list': { method: 'get', path: "/canva-app/setup" },
} as const satisfies RouteArea
