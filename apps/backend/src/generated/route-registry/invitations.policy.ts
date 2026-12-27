// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { invitationsRoutes } from './invitations.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const invitationsPolicies = {
  'invitations.list': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'invitations.accept.create': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'invitations.reject.create': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
} as const satisfies PolicyFor<typeof invitationsRoutes>
