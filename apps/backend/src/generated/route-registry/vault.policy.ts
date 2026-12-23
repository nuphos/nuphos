// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { vaultRoutes } from './vault.routes'
import type { PolicyFor } from '@/routes/registry/types'

export const vaultPolicies = {
  'vault.computer.devices.create': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.computer.items.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.computer.items.get': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.computer.teamKey.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.computers.items.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.computers.items.get': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.devices.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.devices.create': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'vault.devices.delete': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'vault.devices.approve.create': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'vault.devices.computer.put': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'vault.items.list': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.items.delete': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
  'vault.items.get': { access: 'user', scope: 'user', agents: { personal: 'allow', agent: 'allow', run: 'allow' } },
  'vault.items.put': { access: 'user', scope: 'user', agents: { personal: 'allow' } },
} as const satisfies PolicyFor<typeof vaultRoutes>
