// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { inviteRoutes } from './invite.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const invitePolicies = {
  'invite.list': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof inviteRoutes>
