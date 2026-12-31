// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const gitlabAppRoutes = {
  'gitlabApp.setup.list': { method: 'get', path: "/gitlab-app/setup" },
  'gitlabApp.webhook.create': { method: 'post', path: "/gitlab-app/webhook" },
} as const satisfies RouteArea
