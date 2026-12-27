// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const agentJournalRoutes = {
  'agentJournal.list': { method: 'get', path: "/agent-journal" },
  'agentJournal.get': { method: 'get', path: "/agent-journal/:sessionId" },
  'agentJournal.export.list': { method: 'get', path: "/agent-journal/export" },
} as const satisfies RouteArea
