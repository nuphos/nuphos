// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { discordAppRoutes } from './discord-app.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const discordAppPolicies = {
  'discordApp.configured.list': { access: 'public', scope: 'none' },
  'discordApp.setup.list': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof discordAppRoutes>
