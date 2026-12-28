// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const internalRoutes = {
  'internal.wellKnown.jwksJson.list': { method: 'get', path: "/internal/.well-known/jwks.json" },
  'internal.claudeCodeRuntimeSkills.get': { method: 'get', path: "/internal/claude-code-runtime-skills/:teamId" },
  'internal.downloadHandoffRateLimit.create': { method: 'post', path: "/internal/download-handoff-rate-limit" },
} as const satisfies RouteArea
