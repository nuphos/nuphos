// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { meetingsRoutes } from './meetings.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const meetingsPolicies = {
  'meetings.recall.webhook.create': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof meetingsRoutes>
