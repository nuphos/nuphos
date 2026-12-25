// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const whatsappRoutes = {
  'whatsapp.delete': { method: 'delete', path: "/whatsapp" },
  'whatsapp.list': { method: 'get', path: "/whatsapp" },
  'whatsapp.put': { method: 'put', path: "/whatsapp" },
} as const satisfies RouteArea
