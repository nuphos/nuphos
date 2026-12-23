// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { internalRoutes } from './internal.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const internalPolicies = {
  'internal.wellKnown.jwksJson.list': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'internal.claudeCodeRuntimeSkills.get': { access: 'user', scope: 'team', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'internal.downloadHandoffRateLimit.create': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof internalRoutes>
