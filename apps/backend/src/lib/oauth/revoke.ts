import { config } from '@/config'

import { endConnection, isConnectionLive } from './connections'
import { mcpResourceUrl } from './metadata'
import { findRefreshToken, refreshTokenIssuedAt } from './store'
import { verifyAccessToken } from './tokens'

import type { McpGrantRef } from './connections'

async function revokeGrant(grant: McpGrantRef): Promise<void> {
  if (await isConnectionLive(grant, false)) await endConnection(grant.userId, grant.clientId)
}

/** Revokes an MCP OAuth access or refresh token by ending its live connection grant. */
export async function revokeMcpOAuthToken(token: string): Promise<boolean> {
  const base = config.auth.publicBaseUrl
  const access = verifyAccessToken(token, mcpResourceUrl(base), base)

  if (access) {
    await revokeGrant({
      userId: access.sub,
      clientId: access.client_id,
      grantId: access.grant,
      issuedAt: new Date(access.iat * 1000),
    })

    return true
  }
  const refresh = /^[A-Za-z0-9_-]{43}$/u.test(token) ? await findRefreshToken(token) : null

  if (!refresh) return false
  await revokeGrant({
    userId: refresh.userId,
    clientId: refresh.clientId,
    grantId: refresh.grantId,
    issuedAt: refreshTokenIssuedAt(refresh),
  })

  return true
}
