// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const vaultRoutes = {
  'vault.computer.devices.create': { method: 'post', path: "/vault/computer/devices" },
  'vault.computer.items.list': { method: 'get', path: "/vault/computer/items" },
  'vault.computer.items.get': { method: 'get', path: "/vault/computer/items/:name" },
  'vault.computer.teamKey.list': { method: 'get', path: "/vault/computer/team-key" },
  'vault.computers.items.list': { method: 'get', path: "/vault/computers/:deviceId/items" },
  'vault.computers.items.get': { method: 'get', path: "/vault/computers/:deviceId/items/:name" },
  'vault.devices.list': { method: 'get', path: "/vault/devices" },
  'vault.devices.create': { method: 'post', path: "/vault/devices" },
  'vault.devices.delete': { method: 'delete', path: "/vault/devices/:id" },
  'vault.devices.approve.create': { method: 'post', path: "/vault/devices/:id/approve" },
  'vault.devices.computer.put': { method: 'put', path: "/vault/devices/:id/computer" },
  'vault.items.list': { method: 'get', path: "/vault/items" },
  'vault.items.delete': { method: 'delete', path: "/vault/items/:name" },
  'vault.items.get': { method: 'get', path: "/vault/items/:name" },
  'vault.items.put': { method: 'put', path: "/vault/items/:name" },
} as const satisfies RouteArea
