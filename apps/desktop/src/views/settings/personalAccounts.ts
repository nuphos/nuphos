import { isGoogle, isTeamScoped } from '../../types/personal-credentials.ts'

import type { PersonalCredential, PersonalCredentialProvider, TeamGoogleClient } from '../../types'

// Google supports both connection paths; Microsoft connectors remain single-account.
export function canConnectAnotherAccount(
  provider: PersonalCredentialProvider,
  client: TeamGoogleClient | null,
): boolean {
  if (isGoogle(provider)) return Boolean(client?.clientId || client?.composio)

  return provider === 'github' || provider === 'linear'
}

/** Every account that applies in this team: Google grants are per team. */
export function credentialsFor(
  credentials: PersonalCredential[] | null,
  provider: PersonalCredentialProvider,
  teamId: string | undefined,
): PersonalCredential[] {
  return (credentials ?? []).filter(
    (c) => c.provider === provider && (!isTeamScoped(provider) || c.teamId === teamId),
  )
}

// Personal connectors that also appear in the team integration catalog.
export const PERSONAL_CATEGORY: Record<string, string> = {
  gmail: 'messaging',
  outlook: 'messaging',
  'microsoft-teams': 'messaging',
  'google-drive': 'document',
  onedrive: 'document',
  'google-sheets': 'document',
  'google-docs': 'document',
  'google-slides': 'document',
  'google-calendar': 'project-management',
  'outlook-calendar': 'project-management',
}

/** Google services can share a grant for the same account in a team. */
export function disconnectCopy(
  provider: PersonalCredentialProvider,
  client: TeamGoogleClient | null,
): 'account' | 'google' | 'neutral' {
  if (provider === 'github' || provider === 'linear') return 'account'

  return isGoogle(provider) && client?.clientId ? 'google' : 'neutral'
}
