// Google OAuth for the Gmail, Google Drive and Google Calendar Personal Credentials. Each team
// brings its own OAuth client (Team settings); each provider is its own grant
// with its own scopes, issued by the team's client.
import { config } from '@/config'
import { decryptGoogleOAuthClientSecret } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import { getGoogleProfile } from '@/lib/identity/google'
import { parseObjectId } from '@/lib/objectid'
import { teamByosBindings } from '@/models'

import type { ProviderTokens } from './github'

export type GoogleProvider =
  'gmail' | 'google-drive' | 'google-calendar' | 'google-sheets' | 'google-docs' | 'google-slides'

export const GOOGLE_PROVIDERS: readonly GoogleProvider[] = [
  'gmail',
  'google-drive',
  'google-calendar',
  'google-sheets',
  'google-docs',
  'google-slides',
]

const SCOPES: Record<GoogleProvider, string> = {
  // settings.basic covers filters, which gmail.modify does not; contacts.readonly
  // lets the agent look up who to write to.
  gmail: [
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.settings.basic',
    'https://www.googleapis.com/auth/contacts.readonly',
  ].join(' '),
  'google-drive': 'https://www.googleapis.com/auth/drive',
  // Events only: no calendar sharing, ACLs or calendar management.
  'google-calendar': 'https://www.googleapis.com/auth/calendar.events',
  // Edit access to the file type itself; drive stays with the Google Drive provider.
  'google-sheets': 'https://www.googleapis.com/auth/spreadsheets',
  'google-docs': 'https://www.googleapis.com/auth/documents',
  'google-slides': 'https://www.googleapis.com/auth/presentations',
}

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

export function isGoogleProvider(provider: string): provider is GoogleProvider {
  return (GOOGLE_PROVIDERS as readonly string[]).includes(provider)
}

export type GoogleClient = { clientId: string; clientSecret: string }

/** The team's own OAuth client, or null when its admins have not added one. */
export async function teamGoogleClient(teamId: string): Promise<GoogleClient | null> {
  const doc = await teamByosBindings().findOne(
    { _id: parseObjectId(teamId, 'teamId') },
    { projection: { googleOAuthClient: 1 } },
  )
  const stored = doc?.googleOAuthClient

  return stored
    ? {
        clientId: stored.clientId,
        clientSecret: decryptGoogleOAuthClientSecret(stored.encryptedClientSecret),
      }
    : null
}

/**
 * Gmail / Google Drive connect through a team the member belongs to, with that
 * team's client or, when it has none, Composio.
 */
export async function googleTeamFor(userId: string, teamId: string | undefined): Promise<string> {
  if (!teamId || !(await getTeamMembership(userId, teamId))) {
    throw new AppError(403, 'forbidden', 'Connect a Google account from a team you belong to')
  }
  if (!config.byos.composio.apiKey && !(await teamGoogleClient(teamId))) {
    throw new AppError(
      409,
      'google_oauth_client_not_configured',
      'This team has not added a Google OAuth client yet. An administrator can add one in Team settings.',
    )
  }

  return teamId
}

export function googleAuthorizeUrl(args: {
  provider: GoogleProvider
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
}): string {
  const params = new URLSearchParams({
    client_id: args.clientId,
    redirect_uri: args.redirectUri,
    response_type: 'code',
    scope: `openid email ${SCOPES[args.provider]}`,
    state: args.state,
    code_challenge: args.codeChallenge,
    code_challenge_method: 'S256',
    // A refresh token is only issued with offline access on a fresh consent.
    access_type: 'offline',
    prompt: 'select_account consent',
  })

  return `${AUTHORIZE_URL}?${params.toString()}`
}

/** A token endpoint refusal; a 4xx flags the grant as needing the member to reconnect. */
export class GoogleOAuthError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

async function tokenRequest(body: Record<string, string>): Promise<ProviderTokens> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(10_000),
  })
  const raw = (await res.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    refresh_token?: string
    error?: string
    error_description?: string
  }

  if (!res.ok || !raw.access_token) {
    throw new GoogleOAuthError(
      res.status,
      `Google token request failed: ${raw.error_description ?? raw.error ?? String(res.status)}`,
    )
  }

  return {
    accessToken: raw.access_token,
    refreshToken: raw.refresh_token ?? null,
    expiresAt: raw.expires_in ? new Date(Date.now() + raw.expires_in * 1000) : null,
  }
}

export function exchangeGoogleCode(args: {
  clientId: string
  clientSecret: string
  code: string
  redirectUri: string
  codeVerifier: string
}): Promise<ProviderTokens> {
  return tokenRequest({
    client_id: args.clientId,
    client_secret: args.clientSecret,
    code: args.code,
    redirect_uri: args.redirectUri,
    code_verifier: args.codeVerifier,
    grant_type: 'authorization_code',
  })
}

export function refreshGoogleToken(
  client: GoogleClient,
  refreshToken: string,
): Promise<ProviderTokens> {
  return tokenRequest({
    client_id: client.clientId,
    client_secret: client.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  })
}

export async function getGoogleUser(token: string): Promise<{ id: string; login: string }> {
  const profile = await getGoogleProfile(token)

  return { id: profile.id, login: profile.email }
}

/** Google did not confirm a revocation. `retryable` when asking again may succeed. */
export class GoogleRevokeError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'GoogleRevokeError'
  }
}

async function googleErrorCode(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null

  return typeof body?.error === 'string' ? body.error : undefined
}

/**
 * Google revokes the member's whole grant to the client, which covers every
 * Google provider of a team, so callers only revoke the last one. Resolves once
 * Google confirms, or answers `invalid_token` (expired, already revoked or
 * unknown, so nothing is left to end). Throws a `GoogleRevokeError` otherwise.
 */
export async function revokeGoogleToken(token: string): Promise<void> {
  let response: Response

  try {
    response = await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    throw new GoogleRevokeError('Google token revocation did not complete', true, {
      cause: error,
    })
  }
  if (response.ok) return
  if (response.status === 400 && (await googleErrorCode(response)) === 'invalid_token') return
  throw new GoogleRevokeError(
    `Google token revocation failed with HTTP ${String(response.status)}`,
    response.status === 429 || response.status >= 500,
  )
}
