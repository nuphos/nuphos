import { isGoogle, isTeamScoped } from '../../types/personal-credentials.ts'

import type { PersonalCredential, PersonalCredentialProvider } from '../../types'

/** Only these keep several accounts side by side; a Google grant is one per team. */
export const MULTI_ACCOUNT_PROVIDERS: readonly PersonalCredentialProvider[] = ['github', 'linear']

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

/**
 * Which confirmation text a disconnect shows: GitHub and Linear name the account, Google
 * explains its shared grant, and every other provider gets the neutral sentence.
 */
export function disconnectCopy(
  provider: PersonalCredentialProvider,
): 'account' | 'google' | 'neutral' {
  if (provider === 'github' || provider === 'linear') return 'account'

  return isGoogle(provider) ? 'google' : 'neutral'
}
