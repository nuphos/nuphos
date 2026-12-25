// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { webhooksRoutes } from './webhooks.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const webhooksPolicies = {
  'webhooks.create': { access: 'public', scope: 'none' },
  'webhooks.composio.create': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof webhooksRoutes>
