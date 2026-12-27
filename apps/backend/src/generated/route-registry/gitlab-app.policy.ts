// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { gitlabAppRoutes } from './gitlab-app.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const gitlabAppPolicies = {
  'gitlabApp.setup.list': { access: 'public', scope: 'none' },
  'gitlabApp.webhook.create': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof gitlabAppRoutes>
