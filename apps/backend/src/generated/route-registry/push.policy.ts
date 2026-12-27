// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { pushRoutes } from './push.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const pushPolicies = {
  'push.computerSubscriptions.list': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'push.computerSubscriptions.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'push.devices.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'push.devices.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'push.liveActivities.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'push.liveActivities.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
} as const satisfies PolicyFor<typeof pushRoutes>
