import { t } from '../../i18n/index.ts'
import { roleReaches, TEAM_ROLE_CAPABILITIES } from '../../types/team-role-capabilities.ts'

import type { TeamInvitation, TeamMember, TeamRole } from '../../types'
import type { TeamRoleCapabilityId } from '../../types/team-role-capabilities.ts'

export function roleLabel(role: TeamRole): string {
  switch (role) {
    case 'ADMINISTRATOR':
      return t('Administrator')
    case 'EDITOR':
      return t('Editor')
    case 'VIEWER':
      return t('Viewer')
  }
}

export function roleClass(role: TeamRole): string {
  switch (role) {
    case 'ADMINISTRATOR':
      return 'border-action-primary/45 bg-state-selected text-primary'
    case 'EDITOR':
      return 'border-status-success/35 bg-status-success/10 text-status-success'
    case 'VIEWER':
      return 'border-line-control bg-state-selected text-secondary'
  }
}

/** One line on what each role may do, for the invite cards, the role badge and the role menu. */
export function roleSummary(role: TeamRole): string {
  switch (role) {
    case 'ADMINISTRATOR':
      return t('Everything an Editor can do, plus members, integrations and team settings.')
    case 'EDITOR':
      return t(
        'Edits the team’s shared work and uses its credentials, but can’t connect integrations or manage members.',
      )
    case 'VIEWER':
      return t(
        'Sees the team’s work, chats with Bots and runs read-only database queries, but can’t edit shared work or use cloud, Kubernetes or Git credentials.',
      )
  }
}

function capabilityLabel(id: TeamRoleCapabilityId): string {
  switch (id) {
    case 'view-team':
      return t('See the team’s members, Boards, dashboards and connected accounts')
    case 'chat':
      return t('Chat with Bots and work in tasks')
    case 'query-databases':
      return t('Run read-only queries on the team’s databases')
    case 'use-credentials':
      return t('Use the team’s cloud, Kubernetes and Git credentials')
    case 'edit-shared-work':
      return t('Create and edit Boards, designs, architecture diagrams and team dashboards')
    case 'change-databases':
      return t('Draft, approve and run database changes')
    case 'change-monitors':
      return t('Add, change and pause uptime monitors')
    case 'write-team-knowledge':
      return t('Write the team’s skills, instructions and memories')
    case 'create-triggers':
      return t('Create Triggers that start work on a schedule or an event')
    case 'rename-team':
      return t('Rename the team and change its picture')
    case 'connect-integrations':
      return t('Connect or remove cloud accounts, clusters, databases and other integrations')
    case 'manage-members':
      return t('Invite people, change roles and remove members')
    case 'manage-team-settings':
      return t('Manage webhooks, MCP servers, runtimes and allowed email domains')
  }
}

/** The role's can / can't list, in the order of TEAM_ROLE_CAPABILITIES. */
export function roleCapabilities(role: TeamRole): { can: string[]; cannot: string[] } {
  const can: string[] = []
  const cannot: string[] = []

  for (const row of TEAM_ROLE_CAPABILITIES)
    (roleReaches(role, row.minRole) ? can : cannot).push(capabilityLabel(row.id))

  return { can, cannot }
}

export const INVITE_ROLES: readonly TeamRole[] = ['EDITOR', 'VIEWER', 'ADMINISTRATOR']

export function formatDate(value: string): string {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return t('Unknown')

  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export type MemberRow =
  { kind: 'member'; member: TeamMember } | { kind: 'invitation'; invitation: TeamInvitation }

export function rowName(row: MemberRow): string {
  return row.kind === 'member' ? row.member.name || row.member.email : row.invitation.inviteeEmail
}

export function rowEmail(row: MemberRow): string {
  return row.kind === 'member' ? row.member.email : row.invitation.inviteeEmail
}

export function rowDate(row: MemberRow): string {
  return row.kind === 'member' ? row.member.joinedAt : row.invitation.invitedAt
}

export function applyFilter(rows: MemberRow[], filter: string): MemberRow[] {
  const normalized = filter.trim().toLowerCase()

  if (!normalized) return rows

  return rows.filter((row) =>
    (row.kind === 'member'
      ? [row.member.name, row.member.email, row.member.username, roleLabel(row.member.role)]
      : [row.invitation.inviteeEmail, 'invited', 'pending', t('Invited')]
    )
      .join(' ')
      .toLowerCase()
      .includes(normalized),
  )
}
