// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { slackAppRoutes } from './slack-app.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const slackAppPolicies = {
  'slackApp.configured.list': { access: 'public', scope: 'none' },
  'slackApp.setup.list': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof slackAppRoutes>
