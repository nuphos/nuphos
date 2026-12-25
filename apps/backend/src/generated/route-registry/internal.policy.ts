// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { internalRoutes } from './internal.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const internalPolicies = {
  'internal.wellKnown.jwksJson.list': { access: 'public', scope: 'none' },
  'internal.claudeCodeRuntimeSkills.get': { access: 'user', scope: 'team' },
  'internal.downloadHandoffRateLimit.create': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof internalRoutes>
