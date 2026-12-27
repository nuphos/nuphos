// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { pushRoutes } from './push.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const pushPolicies = {
  'push.computerSubscriptions.list': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'push.computerSubscriptions.put': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'push.devices.put': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'push.devices.delete': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'push.liveActivities.put': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'push.liveActivities.delete': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
} as const satisfies PolicyFor<typeof pushRoutes>
