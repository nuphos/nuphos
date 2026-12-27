// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const githubAppRoutes = {
  'githubApp.confirm.create': { method: 'post', path: "/github-app/confirm" },
  'githubApp.install.list': { method: 'get', path: "/github-app/install" },
  'githubApp.setup.list': { method: 'get', path: "/github-app/setup" },
  'githubApp.webhook.create': { method: 'post', path: "/github-app/webhook" },
} as const satisfies RouteArea
