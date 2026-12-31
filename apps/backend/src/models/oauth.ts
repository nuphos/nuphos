import { db } from '@/lib/db'

import type { BindingAccess, BindingShareChoice, EncryptedEnvelope } from '@/models/common'
import type { Collection, ObjectId } from 'mongodb'

export type GitlabPendingOAuth = {
  // The state token returned to the desktop and echoed back by GitLab.
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  hostUrl: string
  clientId: string
  // null when the binding will use the server-default gitlab.com OAuth app.
  encryptedClientSecret: EncryptedEnvelope | null
  // Mongo TTL index removes expired pending records 10 min after expiresAt.
  expiresAt: Date
}

export const gitlabPendingOAuth = (): Collection<GitlabPendingOAuth> =>
  db().collection<GitlabPendingOAuth>('gitlab_oauth_pending')

export type CloudflarePendingOAuth = {
  // The state token returned to the desktop and echoed back by Cloudflare.
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  // Mongo TTL index removes expired pending records once expiresAt passes.
  expiresAt: Date
}

export const cloudflarePendingOAuth = (): Collection<CloudflarePendingOAuth> =>
  db().collection<CloudflarePendingOAuth>('cloudflare_oauth_pending')

/**
 * Result of a completed Cloudflare OAuth callback, keyed by the same `state`
 * token the desktop holds. The desktop polls this so the bind completes, or
 * fails with Cloudflare's reason, even when the `nuphos://` deep link is
 * captured by another app instance. Holds only non-sensitive metadata (never
 * tokens); a Mongo TTL index reaps it.
 */
export type CloudflareOAuthResult = {
  _id: string
  teamId: ObjectId
  expiresAt: Date
  // Set on a bind.
  bindingId?: ObjectId
  accountId?: string
  accountName?: string | null
  // Set when Cloudflare rejected the attempt instead.
  error?: string
  errorDescription?: string
}

export const cloudflareOAuthResult = (): Collection<CloudflareOAuthResult> =>
  db().collection<CloudflareOAuthResult>('cloudflare_oauth_result')
export type LinearPendingOAuth = {
  // The state token returned to the desktop and echoed back by Linear.
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  // Mongo TTL index removes expired pending records 10 min after expiresAt.
  expiresAt: Date
}

export const linearPendingOAuth = (): Collection<LinearPendingOAuth> =>
  db().collection<LinearPendingOAuth>('linear_oauth_pending')

export type JiraPendingOAuth = {
  // The state token returned to the desktop and echoed back by Atlassian.
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  // Mongo TTL index removes expired pending records 10 min after expiresAt.
  expiresAt: Date
}

export const jiraPendingOAuth = (): Collection<JiraPendingOAuth> =>
  db().collection<JiraPendingOAuth>('jira_oauth_pending')

export type AsanaPendingOAuth = {
  // The state token returned to the desktop and echoed back by Asana.
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  // Mongo TTL index removes expired pending records 10 min after expiresAt.
  expiresAt: Date
}

export const asanaPendingOAuth = (): Collection<AsanaPendingOAuth> =>
  db().collection<AsanaPendingOAuth>('asana_oauth_pending')

export type SentryPendingOAuth = {
  // The state token returned to the desktop and echoed back by Sentry.
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  // Mongo TTL index removes expired pending records 10 min after expiresAt.
  expiresAt: Date
}

export const sentryPendingOAuth = (): Collection<SentryPendingOAuth> =>
  db().collection<SentryPendingOAuth>('sentry_oauth_pending')

export type SlackPendingOAuth = {
  _id: string
  teamId: ObjectId
  requesterUserId: string
  // On reinstall, the Slack workspace this team is already bound to. The setup
  // callback rejects approval of a different workspace, since Slack's `team`
  // authorize param only pre-selects (does not enforce) it. Absent on a fresh
  // install, where any workspace is accepted.
  expectedSlackTeamId?: string
  expiresAt: Date
}

export const slackPendingOAuth = (): Collection<SlackPendingOAuth> =>
  db().collection<SlackPendingOAuth>('slack_oauth_pending')

export type PosthogPendingOAuth = {
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  label: string
  region: 'us' | 'eu'
  clientId: string
  redirectUri: string
  encryptedCodeVerifier: EncryptedEnvelope
  requestedScopes: string[]
  // Reconnect: the binding whose grant this authorization replaces.
  integrationId?: ObjectId
  expiresAt: Date
}

export const posthogPendingOAuth = (): Collection<PosthogPendingOAuth> =>
  db().collection<PosthogPendingOAuth>('posthog_oauth_pending')

export type PlaudPendingOAuth = {
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  clientId: string
  redirectUri: string
  encryptedCodeVerifier: EncryptedEnvelope
  expiresAt: Date
}

export const plaudPendingOAuth = (): Collection<PlaudPendingOAuth> =>
  db().collection<PlaudPendingOAuth>('plaud_oauth_pending')

/**
 * A connector grant the provider approved, staged until the requester's own
 * client completes it. `binding` is the provider's binding draft with tokens
 * already encrypted; `persist` for `provider` writes it. TTL-reaped.
 */
export type TrelloPendingOAuth = {
  _id: string
  teamId: ObjectId
  requesterUserId: string
  share?: BindingShareChoice
  /** Set when the connecting client explicitly asked for a write-enabled binding. */
  writeConsent?: boolean
  composioAccountId: string
  expiresAt: Date
}
export const trelloPendingOAuth = (): Collection<TrelloPendingOAuth> =>
  db().collection<TrelloPendingOAuth>('trello_oauth_pending')

// Figma's Composio Connect Link stages the same fields as Trello's.
export const figmaPendingOAuth = (): Collection<TrelloPendingOAuth> =>
  db().collection<TrelloPendingOAuth>('figma_oauth_pending')

// Supabase's Composio Connect Link stages the same fields as Trello's.
export const supabasePendingOAuth = (): Collection<TrelloPendingOAuth> =>
  db().collection<TrelloPendingOAuth>('supabase_oauth_pending')

// A Vercel install waiting for its callback; same fields as Trello's, minus the Composio account.
export const vercelPendingOAuth = (): Collection<Omit<TrelloPendingOAuth, 'composioAccountId'>> =>
  db().collection<Omit<TrelloPendingOAuth, 'composioAccountId'>>('vercel_oauth_pending')

// Canva's Composio Connect Link stages the same fields as Trello's.
export const canvaPendingOAuth = (): Collection<TrelloPendingOAuth> =>
  db().collection<TrelloPendingOAuth>('canva_oauth_pending')

export type ConnectorOAuthReady = {
  _id: string
  /** sha256 of the one-time code delivered only to the approving client. */
  codeHash: string
  provider: string
  teamId: ObjectId
  requesterUserId: string
  binding: Record<string, unknown>
  /** The new binding's member list, decided when the provider called back. */
  access?: BindingAccess
  expiresAt: Date
}

export const connectorOAuthReady = (): Collection<ConnectorOAuthReady> =>
  db().collection<ConnectorOAuthReady>('connector_oauth_ready')
