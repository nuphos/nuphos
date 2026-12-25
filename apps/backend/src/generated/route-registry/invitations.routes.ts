// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const invitationsRoutes = {
  'invitations.list': { method: 'get', path: "/invitations" },
  'invitations.accept.create': { method: 'post', path: "/invitations/:invitationId/accept" },
  'invitations.reject.create': { method: 'post', path: "/invitations/:invitationId/reject" },
} as const satisfies RouteArea
