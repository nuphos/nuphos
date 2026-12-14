import type { TeamRole } from './team.ts'

export type TeamRoleCapabilityId =
  | 'view-team'
  | 'chat'
  | 'query-databases'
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
}

/** Lowest first, so a role's index says which rows it reaches. */
export const TEAM_ROLE_ORDER: readonly TeamRole[] = ['VIEWER', 'EDITOR', 'ADMINISTRATOR']

/**
 * What each role may do, the one source for the members screens' copy (#6839).
 * `apps/backend/src/routes/team-role-capabilities.test.ts` checks each row against the route
 * gates of the routes it lists for that row, or the handler rule that decides it.
 */
export const TEAM_ROLE_CAPABILITIES: readonly TeamRoleCapability[] = [
  { id: 'view-team', minRole: 'VIEWER' },
  { id: 'chat', minRole: 'VIEWER' },
  { id: 'query-databases', minRole: 'VIEWER' },
  { id: 'use-credentials', minRole: 'EDITOR' },
  { id: 'edit-shared-work', minRole: 'EDITOR' },
  { id: 'change-databases', minRole: 'EDITOR' },
  { id: 'change-monitors', minRole: 'EDITOR' },
  { id: 'write-team-knowledge', minRole: 'EDITOR' },
  { id: 'create-triggers', minRole: 'EDITOR' },
  { id: 'rename-team', minRole: 'EDITOR' },
  { id: 'connect-integrations', minRole: 'ADMINISTRATOR' },
  { id: 'manage-members', minRole: 'ADMINISTRATOR' },
  { id: 'manage-team-settings', minRole: 'ADMINISTRATOR' },
]

/** Whether `role` reaches a row that needs `minRole`. */
export function roleReaches(role: TeamRole, minRole: TeamRole): boolean {
  return TEAM_ROLE_ORDER.indexOf(role) >= TEAM_ROLE_ORDER.indexOf(minRole)
}
