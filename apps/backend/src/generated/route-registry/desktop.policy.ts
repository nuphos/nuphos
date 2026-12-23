// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { desktopRoutes } from './desktop.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const desktopPolicies = {
  'desktop.crashReports.create': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'desktop.downloadEmail.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof desktopRoutes>
