// The OAuth code exchange shared by the GitHub, Linear and Google team-client flows.
import { config } from '@/config'
import { getDefaultClientCredentials, getViewer } from '@/lib/byos/linear'
import { exchangeCodeForTokens } from '@/lib/byos/linear-oauth'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'

import { pkceFlow } from './pkce'
import { open, seal } from './seal'

import type { ProviderTokens } from './github'
import type { getTeamMembership } from '@/lib/identity'
import type {
  PersonalCredential,
  PersonalCredentialPendingOAuth,
  PersonalCredentialProvider,
} from '@/models'

export const NAMES: Record<PersonalCredentialProvider, string> = {
  github: 'GitHub',
  linear: 'Linear',
  gmail: 'Gmail',
  'google-drive': 'Google Drive',
  'google-calendar': 'Google Calendar',
  'google-sheets': 'Google Sheets',
  'google-docs': 'Google Docs',
  'google-slides': 'Google Slides',
  outlook: 'Outlook',
  'outlook-calendar': 'Outlook Calendar',
  onedrive: 'OneDrive',
  'microsoft-teams': 'Microsoft Teams',
  robinhood: 'Robinhood',
}

function isLocalhostHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value)

    return parsed.protocol === 'http:' && parsed.hostname === 'localhost'
  } catch {
    return false
  }
}

/**
 * The callback is on the backend's public origin (NUPHOS_PUBLIC_BACKEND_URL).
 * Plain HTTP on localhost is allowed only off-cluster for loopback-capable
 * OAuth 2.1 DCR providers (Robinhood).
 */
export function callbackUrl(provider: PersonalCredentialProvider): string | null {
  const base = publicBackendUrl()

  if (!base) return null
  const trimmed = base.replace(/\/$/u, '')
  const allowLocalhost = provider === 'robinhood' && !config.otel.podNamespace

  if (trimmed.startsWith('https://') || (allowLocalhost && isLocalhostHttpUrl(trimmed))) {
    return `${trimmed}/personal-credentials/${provider}/callback`
  }

  return null
}

export function notConfigured(provider: PersonalCredentialProvider): AppError {
  return new AppError(
    503,
    'personal_credential_not_configured',
    `Personal Credentials for ${NAMES[provider]} are not configured on this server`,
  )
}

type Identity = Pick<
  PersonalCredential,
  'providerUserId' | 'login' | 'workspaceId' | 'workspaceName' | 'teamId'
>

/** Trades the provider's code for a grant, ready to stage. */
export async function exchangeGrant(
  provider: PersonalCredentialProvider,
  pending: PersonalCredentialPendingOAuth,
  code: string,
  membership: Awaited<ReturnType<typeof getTeamMembership>>,
): Promise<NonNullable<PersonalCredentialPendingOAuth['staged']>> {
  const redirectUri = callbackUrl(provider)
  const teamId = pending.teamId
  let tokens: ProviderTokens
  let identity: Identity

  const flow = await pkceFlow(provider, teamId)

  if (flow) {
    if (!flow.client || !redirectUri || !pending.encryptedCodeVerifier) {
      throw notConfigured(provider)
    }
    tokens = await flow.exchange({
      ...flow.client,
      code,
      redirectUri,
      codeVerifier: open(provider, pending.encryptedCodeVerifier),
    })
    const user = await flow.user(tokens.accessToken)

    identity = { providerUserId: user.id, login: user.login }
    // `membership` is non-null here: a departed member was refused above.
    if (teamId && membership) {
      identity = { ...identity, teamId, workspaceName: membership.team.name }
    }
  } else {
    const client = getDefaultClientCredentials()

    if (!client || !redirectUri) throw notConfigured(provider)
    tokens = await exchangeCodeForTokens(client.clientId, client.clientSecret, code, redirectUri)
    const viewer = await getViewer(tokens.accessToken)

    identity = {
      providerUserId: viewer.user.id,
      login: viewer.user.name ?? viewer.user.id,
      workspaceId: viewer.organization.id,
      workspaceName: viewer.organization.name,
    }
  }

  return {
    ...identity,
    encryptedAccessToken: seal(provider, tokens.accessToken),
    encryptedRefreshToken: tokens.refreshToken ? seal(provider, tokens.refreshToken) : null,
    accessTokenExpiresAt: tokens.expiresAt,
  }
}
