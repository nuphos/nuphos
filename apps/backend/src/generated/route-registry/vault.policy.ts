// Generated from the served routes and the current access code. Do not edit by hand, except
// `agents` of a write route, which declares who may call it and is kept as written. Then
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { vaultRoutes } from './vault.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const vaultPolicies = {
  'vault.computer.devices.create': { access: 'user', scope: 'user', agents: { personal: 'deny', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'vault.computer.items.list': { access: 'user', scope: 'user' },
  'vault.computer.items.get': { access: 'user', scope: 'user' },
  'vault.computer.teamKey.list': { access: 'user', scope: 'user' },
  'vault.computers.items.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.computers.items.get': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.devices.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.devices.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'vault.devices.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'vault.devices.approve.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'vault.devices.computer.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'vault.items.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.items.delete': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
  'vault.items.get': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.items.put': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'deny', run: 'deny', bot: 'deny', conversation: 'deny', panel: 'deny' } },
} as const satisfies PolicyFor<typeof vaultRoutes>
