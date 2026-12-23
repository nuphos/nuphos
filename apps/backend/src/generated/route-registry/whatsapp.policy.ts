// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { whatsappRoutes } from './whatsapp.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const whatsappPolicies = {
  'whatsapp.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'whatsapp.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'whatsapp.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof whatsappRoutes>
