import type { TeamRole } from './team.ts'

export type TeamRoleCapabilityId =
  | 'view-team'
  | 'chat'
  | 'use-credentials'
  | 'edit-shared-work'
  | 'change-databases'
  | 'change-monitors'
  | 'write-team-knowledge'
  | 'create-triggers'
  | 'rename-team'
  | 'connect-integrations'
  | 'manage-members'
  | 'manage-team-settings'

export type TeamRoleCapability = {
  id: TeamRoleCapabilityId
  /** The lowest role allowed; each role can do everything the roles below it can. */
  minRole: TeamRole
  /** Routes whose route-access.json level is `minRole`, checked by the backend test. */
  routes: readonly string[]
}

/** Lowest first, so a role's index says which rows it reaches. */
export const TEAM_ROLE_ORDER: readonly TeamRole[] = ['VIEWER', 'EDITOR', 'ADMINISTRATOR']

/**
 * What each role may do, the one source for the members screens' copy (#6839).
 * `apps/backend/src/routes/team-role-capabilities.test.ts` checks every row against the
 * route gates and the handler rules, so a change on either side without the other fails CI.
 */
export const TEAM_ROLE_CAPABILITIES: readonly TeamRoleCapability[] = [
  {
    id: 'view-team',
    minRole: 'VIEWER',
    routes: [
      'GET /teams/:teamId/members',
      'GET /teams/:teamId/boards',
      'GET /teams/:teamId/dashboards',
      'GET /teams/:teamId/aws-accounts',
    ],
  },
  { id: 'chat', minRole: 'VIEWER', routes: ['POST /agent/chat'] },
  {
    id: 'use-credentials',
    minRole: 'EDITOR',
    routes: [
      'GET /teams/:teamId/aws-accounts/:accountId/credentials',
      'GET /teams/:teamId/aws-accounts/:accountId/clusters/:name/kubeconfig',
      'GET /teams/:teamId/onprem-clusters/:clusterId/kubeconfig',
      'GET /teams/:teamId/github-installations/:installationId/token',
      'GET /teams/:teamId/gitlab-bindings/:bindingId/token',
    ],
  },
  {
    id: 'edit-shared-work',
    minRole: 'EDITOR',
    routes: [
      'POST /teams/:teamId/boards',
      'PATCH /teams/:teamId/boards/:boardId',
      'POST /teams/:teamId/designs',
      'POST /teams/:teamId/architecture-diagrams',
      'PUT /teams/:teamId/architecture-diagrams/:diagramId',
    ],
  },
  {
    id: 'change-databases',
    minRole: 'EDITOR',
    routes: [
      'POST /teams/:teamId/database-connections/:connectionId/changes',
      'POST /teams/:teamId/database-connections/:connectionId/changes/:changeId/approve',
      'POST /teams/:teamId/database-connections/:connectionId/changes/:changeId/execute',
    ],
  },
  {
    id: 'change-monitors',
    minRole: 'EDITOR',
    routes: [
      'POST /teams/:teamId/betterstack-integrations/:integrationId/uptime/monitors',
      'POST /teams/:teamId/uptime-kuma-instances/:instanceId/monitors',
      'POST /teams/:teamId/uptime-kuma-instances/:instanceId/monitors/:monitorId/pause',
    ],
  },
  { id: 'write-team-knowledge', minRole: 'EDITOR', routes: ['POST /teams/:teamId/skills/promote'] },
  { id: 'create-triggers', minRole: 'EDITOR', routes: [] },
  {
    id: 'rename-team',
    minRole: 'EDITOR',
    routes: ['PATCH /teams/:teamId', 'PUT /teams/:teamId/avatar'],
  },
  {
    id: 'connect-integrations',
    minRole: 'ADMINISTRATOR',
    routes: [
      'POST /teams/:teamId/aws-accounts',
      'DELETE /teams/:teamId/aws-accounts/:accountId',
      'POST /teams/:teamId/github-installations',
      'POST /teams/:teamId/onprem-clusters',
      'POST /teams/:teamId/linear-workspaces/start-oauth',
      'POST /teams/:teamId/slack-installations/start-oauth',
      'POST /teams/:teamId/database-connections',
      'DELETE /teams/:teamId/database-connections/:connectionId',
    ],
  },
  {
    id: 'manage-members',
    minRole: 'ADMINISTRATOR',
    routes: [
      'POST /teams/:teamId/invitations',
      'PATCH /teams/:teamId/members/:memberId',
      'DELETE /teams/:teamId/members/:memberId',
    ],
  },
  {
    id: 'manage-team-settings',
    minRole: 'ADMINISTRATOR',
    routes: [
      'PUT /teams/:teamId/allowed-email-domains',
      'POST /teams/:teamId/webhooks',
      'POST /teams/:teamId/mcp-servers',
      'POST /teams/:teamId/agent-runtimes',
    ],
  },
]

/** Whether `role` reaches a row that needs `minRole`. */
export function roleReaches(role: TeamRole, minRole: TeamRole): boolean {
  return TEAM_ROLE_ORDER.indexOf(role) >= TEAM_ROLE_ORDER.indexOf(minRole)
}
