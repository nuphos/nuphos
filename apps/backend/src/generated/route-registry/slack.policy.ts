// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { slackRoutes } from './slack.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const slackPolicies = {
  'slack.commands.create': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.events.create': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.interactions.create': { access: 'public', scope: 'none', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.mappings.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.mappings.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.mappings.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.mappings.bots.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.mappings.bots.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.userMappings.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.userMappings.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.userMappings.me.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'slack.userMappings.self.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
} as const satisfies PolicyFor<typeof slackRoutes>
