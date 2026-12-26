import { call } from './client'

import type {
  PersonalCredential,
  PersonalCredentialDeepLinkProvider,
  PersonalCredentialProvider,
} from '../../src/types/team'

// The signed-in member's own GitHub / Linear grants — user-scoped, not team-scoped.
export async function listPersonalCredentials(): Promise<PersonalCredential[]> {
  const res = await call<{ credentials: PersonalCredential[] }>('GET', '/personal-credentials')

  return res.credentials
}

// Gmail / Google Drive connect through a team's own Google OAuth client.
export function startPersonalCredential(
  provider: PersonalCredentialProvider,
  teamId?: string,
): Promise<{ authorizeUrl: string; state: string }> {
  return call('POST', `/personal-credentials/${provider}/start`, teamId ? { teamId } : undefined, {
    retry: false,
  })
}

/** The team's own client, and whether members can connect through Composio without one. */
export async function getTeamGoogleClient(
  teamId: string,
): Promise<{ clientId: string | null; composio: boolean; redirectUris: string[] }> {
  const res = await call<{
    clientId: string | null
    composio?: boolean
    redirectUris?: string[]
  }>('GET', `/teams/${teamId}/google-oauth-client`)

  return {
    clientId: res.clientId,
    composio: res.composio ?? false,
    redirectUris: res.redirectUris ?? [],
  }
}

export async function setTeamGoogleClient(
  teamId: string,
  clientId: string,
  clientSecret: string,
): Promise<void> {
  await call(
    'PUT',
    `/teams/${teamId}/google-oauth-client`,
    { clientId, clientSecret },
    {
      retry: false,
    },
  )
}

export async function deleteTeamGoogleClient(teamId: string): Promise<void> {
  await call('DELETE', `/teams/${teamId}/google-oauth-client`, undefined, { retry: false })
}

export async function deletePersonalCredential(
  provider: PersonalCredentialProvider,
  teamId?: string,
  connectionId?: string,
): Promise<void> {
  const params = new URLSearchParams()

  if (teamId) params.set('teamId', teamId)
  if (connectionId) params.set('connectionId', connectionId)
  const query = params.size ? `?${params.toString()}` : ''

  await call('DELETE', `/personal-credentials/${provider}${query}`, undefined, { retry: false })
}

export function completePersonalCredential(
  provider: PersonalCredentialDeepLinkProvider,
  state: string,
  code: string,
): Promise<
  Omit<Partial<PersonalCredential>, 'provider'> & {
    provider?: PersonalCredentialDeepLinkProvider
    serverId?: string
    teamId?: string
  }
> {
  return call(
    'POST',
    `/personal-credentials/${provider}/complete`,
    { state, code },
    { retry: false },
  )
}
