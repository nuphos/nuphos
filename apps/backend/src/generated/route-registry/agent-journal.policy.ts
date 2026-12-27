// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { agentJournalRoutes } from './agent-journal.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const agentJournalPolicies = {
  'agentJournal.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'agentJournal.get': { access: 'user', scope: 'conversation', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'agentJournal.export.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof agentJournalRoutes>
