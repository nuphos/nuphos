// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { larkRoutes } from './lark.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const larkPolicies = {
  'lark.availableChats.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'lark.events.create': { access: 'public', scope: 'none', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'lark.mappings.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'lark.mappings.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'lark.mappings.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'lark.pairCode.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'lark.userMappings.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'lark.userMappings.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
} as const satisfies PolicyFor<typeof larkRoutes>
