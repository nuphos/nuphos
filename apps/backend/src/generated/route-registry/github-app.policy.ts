// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { githubAppRoutes } from './github-app.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const githubAppPolicies = {
  'githubApp.confirm.create': { access: 'public', scope: 'none', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'githubApp.install.list': { access: 'public', scope: 'none' },
  'githubApp.setup.list': { access: 'public', scope: 'none' },
  'githubApp.webhook.create': { access: 'public', scope: 'none', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
} as const satisfies PolicyFor<typeof githubAppRoutes>
