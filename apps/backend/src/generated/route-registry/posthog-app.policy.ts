// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { posthogAppRoutes } from './posthog-app.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const posthogAppPolicies = {
  'posthogApp.callback.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'posthogApp.clientMetadataJson.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'posthogApp.clientMetadata.get': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'posthogApp.clientMetadata.s.get': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof posthogAppRoutes>
