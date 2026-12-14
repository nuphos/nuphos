import type { OpenAbProvider } from '@/lib/claude-code-preview/runtime-provider'
import type { TeamCapabilities, TeamEncryption } from '@/lib/identity/encryption'

export type BindingShareDefault = 'private' | 'team'

export type NuphosUser = {
  id: string
  email: string
  name: string
  username: string
  avatarURL: string
  language: string
  createdAt: string
}

export type NuphosTeamRole = 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER'

export type NuphosTeam = {
  id: string
  name: string
  avatarUrl: string
  ownerID: string | null
  contactEmails: string[]
  allowedEmailDomains: string[]
  agentRuntime: OpenAbProvider
  /** Who a newly connected binding is shared with when its owner does not say. */
  bindingShareDefault?: BindingShareDefault
  createdAt: string
  role?: NuphosTeamRole
  billing: TeamBillingSummary
  /** Free Boxes the cleanup deleted, newest last; a Task on one says why it is gone. */
  freeBoxesDeleted?: { deviceId: string; at: string }[]
  encryption: TeamEncryption
  /** What the server may do with this team's text; clients read this, not `encryption`. */
  capabilities: TeamCapabilities
}

export type TeamUpdateInput = {
  name?: string
}

export type TeamMembership = {
  role: NuphosTeamRole
  team: NuphosTeam
}

export type NuphosTeamMember = NuphosUser & {
  role: NuphosTeamRole
  joinedAt: string
  // Set only for members surfaced via `includeRemoved` — the ISO time the
  // member was removed (soft-deleted) from the team. Absent for active members.
  removedAt?: string
}

export type AuthenticatedIdentity = {
  user: NuphosUser
  cacheHit: boolean
  provider: 'nuphos'
  /** Set when the token is a sign-in session rather than an agent-run JWT. */
  sessionId?: string
  /** A JWT minted for an agent run, not a sign-in. */
  agentRun?: boolean
}

/** Compatibility summary for older clients. Access is always free. */
export type TeamBillingSummary = { activated: boolean; active: boolean }
export type TeamBilling = Record<string, unknown>
