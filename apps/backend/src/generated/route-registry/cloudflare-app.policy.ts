// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { cloudflareAppRoutes } from './cloudflare-app.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const cloudflareAppPolicies = {
  'cloudflareApp.result.get': { access: 'public', scope: 'none' },
  'cloudflareApp.setup.list': { access: 'public', scope: 'none' },
} as const satisfies PolicyFor<typeof cloudflareAppRoutes>
