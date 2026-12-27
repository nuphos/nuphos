// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const pushRoutes = {
  'push.computerSubscriptions.list': { method: 'get', path: "/push/computer-subscriptions" },
  'push.computerSubscriptions.put': { method: 'put', path: "/push/computer-subscriptions/:deviceId" },
  'push.devices.put': { method: 'put', path: "/push/devices" },
  'push.devices.delete': { method: 'delete', path: "/push/devices/:token" },
  'push.liveActivities.put': { method: 'put', path: "/push/live-activities" },
  'push.liveActivities.delete': { method: 'delete', path: "/push/live-activities/:token" },
} as const satisfies RouteArea
