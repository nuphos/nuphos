import { decryptCustomMcpSecret } from '@/lib/byos/secrets'

import { mcpServerAuthType } from './team-servers'

import type { TeamMcpServer } from './team-servers'

export type ResolveCustomMcpOAuthToken = (
  server: TeamMcpServer,
) => Promise<{ status: 'connected'; token: string } | { status: 'not_signed_in' | 'expired' }>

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
  resolveOAuthToken?: ResolveCustomMcpOAuthToken,
): Promise<{ headers: { name: string; value: string }[]; isOAuth: boolean } | { notice: string }> {
  if (mcpServerAuthType(server) === 'oauth') {
    const auth = resolveOAuthToken
      ? await resolveOAuthToken(server)
      : ({ status: 'not_signed_in' } as const)

    if (auth.status !== 'connected') {
      return {
        notice:
          auth.status === 'expired'
            ? `${server.name} was not added: your sign-in expired. Sign in again.`
            : `${server.name} was not added: sign in with your own account first.`,
      }
    }

    return { headers: [{ name: 'Authorization', value: `Bearer ${auth.token}` }], isOAuth: true }
  }
  const headers = openHeaders(server)

  return headers
    ? { headers, isOAuth: false }
    : { notice: `${server.name} was not added: its headers could not be decrypted. Re-enter them.` }
}
