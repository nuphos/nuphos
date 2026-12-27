// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { adminRoutes } from './admin.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const adminPolicies = {
  'admin.accountDeletions.list': { access: 'user', scope: 'user' },
  'admin.accountDeletions.update': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.agent.conversations.list': { access: 'user', scope: 'user' },
  'admin.agent.conversations.get': { access: 'user', scope: 'conversation' },
  'admin.agent.conversations.rewake.create': { access: 'user', scope: 'conversation', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.agent.directory.list': { access: 'user', scope: 'user' },
  'admin.agent.directory.search.list': { access: 'user', scope: 'user' },
  'admin.agent.events.get': { access: 'user', scope: 'user' },
  'admin.agent.feedback.list': { access: 'user', scope: 'user' },
  'admin.agent.stats.list': { access: 'user', scope: 'user' },
  'admin.botFaces.put': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.directory.teams.list': { access: 'user', scope: 'user' },
  'admin.directory.teams.delete': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.directory.teams.get': { access: 'user', scope: 'user' },
  'admin.directory.users.list': { access: 'user', scope: 'user' },
  'admin.directory.users.get': { access: 'user', scope: 'user' },
  'admin.directory.users.mfaReset.create': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.finops.summary.list': { access: 'user', scope: 'user' },
  'admin.finops.teams.users.list': { access: 'user', scope: 'team' },
  'admin.finops.teams.users.sessions.list': { access: 'user', scope: 'team' },
  'admin.overview.list': { access: 'user', scope: 'user' },
  'admin.session.list': { access: 'user', scope: 'user' },
  'admin.skills.history.list': { access: 'user', scope: 'user' },
  'admin.skills.manifest.list': { access: 'user', scope: 'user' },
  'admin.skills.object.delete': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.skills.object.list': { access: 'user', scope: 'user' },
  'admin.skills.object.create': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.skills.objects.list': { access: 'user', scope: 'user' },
  'admin.skills.scopes.list': { access: 'user', scope: 'user' },
  'admin.skills.skill.delete': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.teams.faces.put': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'admin.telemetry.list': { access: 'user', scope: 'user' },
  'admin.telemetry.put': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
} as const satisfies PolicyFor<typeof adminRoutes>
