// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import type { RouteArea } from '@/routes/registry/types'

export const adminRoutes = {
  'admin.accountDeletions.list': { method: 'get', path: "/admin/account-deletions" },
  'admin.accountDeletions.update': { method: 'patch', path: "/admin/account-deletions/:id" },
  'admin.agent.conversations.list': { method: 'get', path: "/admin/agent/conversations" },
  'admin.agent.conversations.get': { method: 'get', path: "/admin/agent/conversations/:sessionId" },
  'admin.agent.conversations.rewake.create': { method: 'post', path: "/admin/agent/conversations/:sessionId/rewake" },
  'admin.agent.directory.list': { method: 'get', path: "/admin/agent/directory" },
  'admin.agent.directory.search.list': { method: 'get', path: "/admin/agent/directory/search" },
  'admin.agent.events.get': { method: 'get', path: "/admin/agent/events/:conversationId" },
  'admin.agent.feedback.list': { method: 'get', path: "/admin/agent/feedback" },
  'admin.botFaces.put': { method: 'put', path: "/admin/bot-faces/:name" },
  'admin.directory.teams.list': { method: 'get', path: "/admin/directory/teams" },
  'admin.directory.teams.delete': { method: 'delete', path: "/admin/directory/teams/:id" },
  'admin.directory.teams.get': { method: 'get', path: "/admin/directory/teams/:id" },
  'admin.directory.users.list': { method: 'get', path: "/admin/directory/users" },
  'admin.directory.users.get': { method: 'get', path: "/admin/directory/users/:id" },
  'admin.directory.users.mfaReset.create': { method: 'post', path: "/admin/directory/users/:id/mfa-reset" },
  'admin.session.list': { method: 'get', path: "/admin/session" },
  'admin.skills.history.list': { method: 'get', path: "/admin/skills/history" },
  'admin.skills.manifest.list': { method: 'get', path: "/admin/skills/manifest" },
  'admin.skills.object.delete': { method: 'delete', path: "/admin/skills/object" },
  'admin.skills.object.list': { method: 'get', path: "/admin/skills/object" },
  'admin.skills.object.create': { method: 'post', path: "/admin/skills/object" },
  'admin.skills.objects.list': { method: 'get', path: "/admin/skills/objects" },
  'admin.skills.scopes.list': { method: 'get', path: "/admin/skills/scopes" },
  'admin.skills.skill.delete': { method: 'delete', path: "/admin/skills/skill" },
  'admin.teams.faces.put': { method: 'put', path: "/admin/teams/:id/faces" },
  'admin.telemetry.list': { method: 'get', path: "/admin/telemetry" },
  'admin.telemetry.put': { method: 'put', path: "/admin/telemetry" },
} as const satisfies RouteArea
