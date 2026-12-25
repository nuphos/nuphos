import { ObjectId } from 'mongodb'

import { decryptCustomMcpSecret } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { teamMcpServers } from '@/lib/mcp/team-servers'
import { CUSTOM_MCP_PROVIDER } from '@/models'

import { OAuth21UpstreamError, registerOAuth21Client } from './oauth21'

import type { OAuth21Fetch } from './oauth21'
import type { PersonalCredential } from '@/models'

/** Registers Nuphos with a custom MCP server's authorization server, saying why when it cannot. */
export async function registerCustomMcpClient(
  registrationEndpoint: string | undefined,
  redirectUri: string,
  fetchFn: OAuth21Fetch,
): Promise<string> {
  if (!registrationEndpoint) {
    throw new AppError(
      400,
      'oauth_client_id_required',
      'This MCP server does not advertise Dynamic Client Registration. Configure a Client ID in Advanced settings.',
    )
  }
  try {
    return await registerOAuth21Client(registrationEndpoint, redirectUri, fetchFn)
  } catch (error) {
    if (!(error instanceof OAuth21UpstreamError)) throw error
    // Only a spec-shaped error code is safe to repeat; the rest of the body is not.
    const code = /^[a-z_]{1,64}$/u.exec(error.oauthError ?? '')?.[0]
    const detail = [`HTTP ${String(error.status)}`, code].filter(Boolean).join(', ')

    throw new AppError(
      error.status >= 500 ? 503 : 400,
      'oauth_registration_failed',
      `This MCP server did not register Nuphos as a sign-in client (${detail}). Set a Client ID from the provider in Advanced settings, or switch the connector to Static headers with an API token.`,
    )
  }
}

/**
 * Resolves the live OAuth client ID and optional client secret for an OAuth 2.1
 * personal grant. For custom MCP servers, manual client credentials are read
 * from `team_mcp_servers` so rotating a server secret takes effect immediately
 * without stale per-grant copies.
 */
export async function resolveOAuth21ClientCredentials(
  doc: PersonalCredential,
): Promise<{ clientId: string; clientSecret?: string } | null> {
  if (!doc.oauth) return null
  if (doc.provider === CUSTOM_MCP_PROVIDER && doc.teamId && doc.customMcpServerId) {
    const server = ObjectId.isValid(doc.customMcpServerId)
      ? await teamMcpServers().findOne({
          _id: ObjectId.createFromHexString(doc.customMcpServerId),
          teamId: doc.teamId,
        })
      : null
    const clientId = server?.oauth?.clientId ?? doc.oauth.clientId
    const clientSecret = server?.oauth?.encryptedClientSecret
      ? decryptCustomMcpSecret(server.oauth.encryptedClientSecret)
      : undefined

    return { clientId, clientSecret }
  }

  return { clientId: doc.oauth.clientId }
}
