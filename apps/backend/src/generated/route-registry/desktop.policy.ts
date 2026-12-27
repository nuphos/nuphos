// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { desktopRoutes } from './desktop.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const desktopPolicies = {
  'desktop.crashReports.create': { access: 'public', scope: 'none', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'desktop.downloadEmail.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow', bot: 'deny', conversation: 'deny', panel: 'deny' } },
} as const satisfies PolicyFor<typeof desktopRoutes>
