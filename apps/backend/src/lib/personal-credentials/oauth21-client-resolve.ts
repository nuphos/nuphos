import { ObjectId } from 'mongodb'

import { decryptCustomMcpSecret } from '@/lib/byos/secrets'
import { teamMcpServers } from '@/lib/mcp/team-servers'
import { CUSTOM_MCP_PROVIDER } from '@/models'

import type { PersonalCredential } from '@/models'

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
