import { canMintCredentials } from '@/lib/byos/credential-role'
import { decryptCustomMcpSecret } from '@/lib/byos/secrets'

import { mcpServerAuthType } from './team-servers'

import type { TeamMcpServer } from './team-servers'
import type { CustomMcpOAuthTokenResult } from '@/lib/personal-credentials/custom-mcp-oauth-store'

export type ResolveCustomMcpOAuthToken = (
  server: TeamMcpServer,
) => Promise<CustomMcpOAuthTokenResult>

/** Said to the person when `canUseStaticHeaders` refuses; `ADMIN_ONLY_CODE` is its error code. */
export const ADMIN_ONLY_REASON =
  'it uses static headers, so the person sending the message and the owner of the conversation ' +
  'must both be team Admins. Ask an Admin to run this from their own conversation, or to switch ' +
  'the server to browser sign-in.'
export const ADMIN_ONLY_CODE = 'mcp_server_admin_required'

/**
 * Static headers are the team's own credentials, for its Admins. Roles are read now, not when
 * the server was selected, and everyone the request acts for must be an Admin.
 */
export async function canUseStaticHeaders(
  teamId: string,
  principals: readonly string[],
): Promise<boolean> {
  return canMintCredentials(teamId, [...principals], ['ADMINISTRATOR'])
}

function openHeaders(server: TeamMcpServer): { name: string; value: string }[] | undefined {
  try {
    return server.headers.map((header) => ({
      name: header.name,
      value: decryptCustomMcpSecret(header.value),
    }))
  } catch {
    return undefined
  }
}

export async function resolveServerHeaders(
  server: TeamMcpServer,
  staticHeadersAllowed: boolean,
  resolveOAuthToken?: ResolveCustomMcpOAuthToken,
): Promise<{ headers: { name: string; value: string }[] } | { notice: string }> {
  if (mcpServerAuthType(server) === 'oauth') {
    const auth = resolveOAuthToken
      ? await resolveOAuthToken(server)
      : ({ status: 'not_signed_in' } as const)

    if (auth.status === 'connected') {
      return { headers: [{ name: 'Authorization', value: `Bearer ${auth.token}` }] }
    }
    const reason =
      auth.status === 'expired'
        ? 'your sign-in expired. Sign in again.'
        : auth.status === 'unavailable'
          ? 'your sign-in could not be refreshed right now. Try again shortly.'
          : 'sign in with your own account first.'

    return { notice: `${server.name} was not added: ${reason}` }
  }
  if (!staticHeadersAllowed) return { notice: `${server.name} was not added: ${ADMIN_ONLY_REASON}` }
  const headers = openHeaders(server)

  return headers
    ? { headers }
    : { notice: `${server.name} was not added: its headers could not be decrypted. Re-enter them.` }
}
