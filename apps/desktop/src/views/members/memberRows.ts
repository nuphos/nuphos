import { t } from '../../i18n/index.ts'

import type { TeamInvitation, TeamMember, TeamRole } from '../../types'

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

/** The members and roles docs page, which lists what each role can do. */
export const ROLES_DOCS_URL = 'https://docs.nuphos.ai/team/members-and-roles'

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
