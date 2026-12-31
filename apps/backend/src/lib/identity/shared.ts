import { runtimeProvider } from '@/lib/claude-code-preview/runtime-provider'
import { db } from '@/lib/db'
import { capabilities } from '@/lib/identity/encryption'

import type { EncryptionState } from '@/lib/identity/encryption'
import type { UserMfa, UserMfaPending } from '@/lib/identity/mfa'
import type { SignupSource } from '@/lib/identity/signup-source'
import type {
  NuphosTeam,
  NuphosTeamRole,
  NuphosUser,
  TeamBilling,
  TeamBillingSummary,
} from '@/lib/identity/types'
import type { Collection, ObjectId } from 'mongodb'

export type NuphosUserDoc = {
  _id: ObjectId
  email: string
  name: string
  username: string
  avatarURL: string
  language: string
  aiConsent?: { version: string; accepted: boolean; updatedAt: Date }
  /** Installations that turned the usage data setting off; any one stops server-side analytics. */
  usageDataOffDevices?: string[]
  passwordHash?: string
  sessionsInvalidBefore?: number
  profileEdited?: boolean
  appleID?: string
  googleID?: string
  oidcID?: string
  /** Where the account came from, set once at signup (signup-source.ts). */
  signupSource?: SignupSource
  /** Optional two-factor authentication (mfa.ts). */
  mfa?: UserMfa
  mfaPending?: UserMfaPending
  mfaFailures?: { count: number; since: Date }
  /** A passkey ceremony's challenge for this account (mfa-passkeys.ts). */
  passkeyChallenge?: { value: string; createdAt: Date }
  /** When every connected app was last signed out; approvals up to then stay refused. */
  mcpDisconnectedAt?: Date
  createdAt: Date
  updatedAt: Date
  deletedAt?: Date
}

export type NuphosTeamDoc = {
  /** Approval claims serialize with team/member revocation on this document. */
  discordApprovalFence?: string
  _id: ObjectId
  name: string
  avatarUrl: string
  ownerID: ObjectId
  contactEmails: string[]
  allowedEmailDomains?: string[]
  /** Stored value; the retired `nuphos` and absent both map to Claude Code. */
  agentRuntime?: string
  members: {
    userId: ObjectId
    role: NuphosTeamRole
    joinedAt: Date
    deletedAt?: Date
  }[]
  billing?: TeamBilling
  /** vCPUs the team's running Boxes may use; written only by the billing service. */
  boxVcpuLimit?: number
  /** Faces beyond the open ones that this team can pick; set by an admin. */
  availableFaces?: string[]
  /** USD of Monid usage included each month; written only by the billing service. */
  monidMonthlyIncludedUsd?: number
  /** Included meeting bot minutes per UTC month; unset falls back to the deployment default. */
  meetingsMonthlyIncludedMinutes?: number
  /** Minutes a month the team may spend in live voice calls; written only by the billing service. */
  voiceMinutesLimit?: number
  /** Where the plan behind those limits is billed; written only by the billing service. */
  planSource?: 'stripe' | 'apple'
  /** Held while a Box starts in this team, so two starts cannot both pass its limit. */
  boxStartLease?: { token: string; until: Date }
  /** The latest free Boxes the cleanup deleted (#6122), so a Task on one can say why it is gone. */
  freeBoxesDeleted?: { deviceId: string; at: Date }[]
  /** End-to-end encryption (#7147); unset is `off`. */
  encryption?: { state: EncryptionState; since: Date }
  /** An administrator turned agent memory off (#7802); unset is on. */
  memoryOff?: true
  createdAt: Date
  updatedAt: Date
  deletedAt?: Date
}

export const users = (): Collection<NuphosUserDoc> => db().collection<NuphosUserDoc>('users')

export const teams = (): Collection<NuphosTeamDoc> => db().collection<NuphosTeamDoc>('teams')

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function mapUser(user: NuphosUserDoc): NuphosUser {
  return {
    id: user._id.toHexString(),
    email: user.email,
    name: user.name,
    username: user.username,
    avatarURL: user.avatarURL,
    language: user.language,
    createdAt: user.createdAt.toISOString(),
  }
}

export function mapTeam(team: NuphosTeamDoc): NuphosTeam {
  return {
    id: team._id.toHexString(),
    name: team.name,
    avatarUrl: team.avatarUrl,
    ownerID: team.ownerID.toHexString(),
    contactEmails: team.contactEmails,
    allowedEmailDomains: team.allowedEmailDomains ?? [],
    agentRuntime: runtimeProvider(team.agentRuntime),
    createdAt: team.createdAt.toISOString(),
    billing: summarizeBilling(),
    freeBoxesDeleted: team.freeBoxesDeleted?.map(({ deviceId, at }) => ({
      deviceId,
      at: at.toISOString(),
    })),
    encryption: {
      state: team.encryption?.state ?? 'off',
      since: team.encryption?.since.toISOString() ?? null,
    },
    capabilities: capabilities(team.encryption?.state, team.memoryOff),
  }
}

/** Compatibility for older clients: every workspace has full access. */
export function summarizeBilling(): TeamBillingSummary {
  return { activated: true, active: true }
}
