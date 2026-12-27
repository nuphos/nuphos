// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const slackRoutes = {
  'slack.commands.create': { method: 'post', path: "/slack/commands" },
  'slack.events.create': { method: 'post', path: "/slack/events" },
  'slack.interactions.create': { method: 'post', path: "/slack/interactions" },
  'slack.mappings.list': { method: 'get', path: "/slack/mappings" },
  'slack.mappings.put': { method: 'put', path: "/slack/mappings" },
  'slack.mappings.delete': { method: 'delete', path: "/slack/mappings/:workspaceId/:channelId" },
  'slack.mappings.bots.create': { method: 'post', path: "/slack/mappings/:workspaceId/:channelId/bots" },
  'slack.mappings.bots.delete': { method: 'delete', path: "/slack/mappings/:workspaceId/:channelId/bots/:botSessionId" },
  'slack.userMappings.put': { method: 'put', path: "/slack/user-mappings" },
  'slack.userMappings.delete': { method: 'delete', path: "/slack/user-mappings/:workspaceId/:slackUserId" },
  'slack.userMappings.me.list': { method: 'get', path: "/slack/user-mappings/me" },
  'slack.userMappings.self.put': { method: 'put', path: "/slack/user-mappings/self" },
} as const satisfies RouteArea
