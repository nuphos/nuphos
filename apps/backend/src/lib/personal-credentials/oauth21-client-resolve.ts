import { ObjectId } from 'mongodb'

import { decryptCustomMcpSecret } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { teamMcpServers } from '@/lib/mcp/team-servers'
import { CUSTOM_MCP_PROVIDER } from '@/models'

import { OAuth21UpstreamError, registerOAuth21Client } from './oauth21'

import type { OAuth21Fetch } from './oauth21'
import type { PersonalCredential } from '@/models'

/** Tells a refusal, which trying again cannot fix, from a passing failure. */
function registrationError(
  { status, oauthError, failure }: OAuth21UpstreamError,
  redirectUri: string,
): AppError {
  // Without a failure of kind `http` the status is a placeholder the server never sent.
  const received = failure?.kind === 'http' ? status : undefined
  // Only a spec-shaped error code is safe to repeat; the rest of the body is not.
  const code = /^[a-z_]{1,64}$/u.exec(oauthError ?? '')?.[0]
  const detail = [received && `HTTP ${String(received)}`, code].filter(Boolean).join(', ')
  const suffix = detail ? ` (${detail})` : ''

  if (received && received >= 400 && received < 500 && received !== 408 && received !== 429) {
    return new AppError(
      400,
      'oauth_registration_failed',
      `This MCP server did not register Nuphos as a sign-in client${suffix}. If it only accepts listed redirect URLs, ask its admin to allow ${redirectUri} and try again. Otherwise ask a team admin to set a Client ID from the provider under Advanced, or to switch the connector to Static headers with an API token.`,
      { httpStatus: received, oauthError: code, redirectUri },
    )
  }

  return new AppError(
    503,
    'oauth_registration_unavailable',
    `Could not register Nuphos with this MCP server${suffix}. Try again.`,
  )
}

/**
 * Registers Nuphos with a custom MCP server's authorization server, saying why when it cannot.
 * A server that will not register us but reads Client ID Metadata Documents gets
 * `metadataDocumentUrl` as the client ID instead.
 */
export async function registerCustomMcpClient(
  registrationEndpoint: string | undefined,
  redirectUri: string,
  fetchFn: OAuth21Fetch,
  metadataDocumentUrl?: string,
): Promise<string> {
  if (!registrationEndpoint) {
    if (metadataDocumentUrl) return metadataDocumentUrl
    throw new AppError(
      400,
      'oauth_client_id_required',
      `This MCP server does not advertise Dynamic Client Registration. Configure a Client ID in Advanced settings, and register ${redirectUri} as its redirect URL.`,
      { redirectUri },
    )
  }
  try {
    return await registerOAuth21Client(registrationEndpoint, redirectUri, fetchFn)
  } catch (error) {
    if (!(error instanceof OAuth21UpstreamError)) throw error
    const reason = registrationError(error, redirectUri)

    if (metadataDocumentUrl && reason.code === 'oauth_registration_failed') {
      return metadataDocumentUrl
    }
    throw reason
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
