// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { personalCredentialsRoutes } from './personal-credentials.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const personalCredentialsPolicies = {
  'personalCredentials.list': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'personalCredentials.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'personalCredentials.callback.list': { access: 'public', scope: 'none' },
  'personalCredentials.complete.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'personalCredentials.start.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
} as const satisfies PolicyFor<typeof personalCredentialsRoutes>
