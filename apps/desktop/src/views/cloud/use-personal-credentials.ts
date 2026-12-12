import {
  personalCredentialsChanged,
  usePersonalCredentialsQuery,
  useTeamGoogleClientQuery,
} from '../../lib/query/account'

/** The member's own accounts and whether this team can connect Google ones, kept fresh. */
export function usePersonalCredentials(teamId: string) {
  // Status only decorates the rows; if it cannot be read they still offer Connect.
  const credentials = usePersonalCredentialsQuery().data ?? null
  // Whether Google accounts can connect here; unknown (null) leaves Connect to say why if not.
  const googleClient = useTeamGoogleClientQuery(teamId).data ?? null

  return { credentials, googleClient, refresh: personalCredentialsChanged }
}
