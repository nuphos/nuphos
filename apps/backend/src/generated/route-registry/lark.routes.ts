// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const larkRoutes = {
  'lark.availableChats.list': { method: 'get', path: "/lark/available-chats" },
  'lark.events.create': { method: 'post', path: "/lark/events/:appId" },
  'lark.mappings.list': { method: 'get', path: "/lark/mappings" },
  'lark.mappings.put': { method: 'put', path: "/lark/mappings" },
  'lark.mappings.delete': { method: 'delete', path: "/lark/mappings/:chatId" },
  'lark.pairCode.create': { method: 'post', path: "/lark/pair-code" },
  'lark.userMappings.list': { method: 'get', path: "/lark/user-mappings" },
  'lark.userMappings.delete': { method: 'delete', path: "/lark/user-mappings/:openId" },
} as const satisfies RouteArea
