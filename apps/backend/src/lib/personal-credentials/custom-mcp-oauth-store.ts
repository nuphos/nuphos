import { parseObjectId } from '@/lib/objectid'
import { CUSTOM_MCP_PROVIDER, personalCredentials } from '@/models'

import { personalTokenOf } from './handout'
import { revokeQuietly } from './revoke'

export type CustomMcpOAuthStatus = 'not_signed_in' | 'connected' | 'expired'

export async function disconnectCustomMcpOAuth(
  userId: string,
  teamId: string,
  serverId: string,
): Promise<void> {
  const normalizedId = parseObjectId(serverId, 'mcpServerId').toHexString()
  const doc = await personalCredentials().findOneAndDelete({
    userId,
    provider: CUSTOM_MCP_PROVIDER,
    teamId,
    customMcpServerId: normalizedId,
  })

  if (doc) await revokeQuietly(doc)
}

/** Deletes and best-effort revokes every member's personal OAuth grant for one custom MCP server. */
export async function revokeAllGrantsForCustomMcpServer(
  teamId: string,
  serverId: string,
): Promise<void> {
  const filter = {
    provider: CUSTOM_MCP_PROVIDER,
    teamId,
    customMcpServerId: serverId,
  }
  const docs = await personalCredentials().find(filter).toArray()

  if (docs.length === 0) return
  await personalCredentials().deleteMany(filter)
  await Promise.all(docs.map((doc) => revokeQuietly(doc)))
}

export async function customMcpOAuthStatuses(
  userId: string,
  teamId: string,
  serverIds: readonly string[],
): Promise<Map<string, CustomMcpOAuthStatus>> {
  const statuses = new Map<string, CustomMcpOAuthStatus>()

  if (serverIds.length === 0) return statuses
  const docs = await personalCredentials()
    .find(
      {
        userId,
        provider: CUSTOM_MCP_PROVIDER,
        teamId,
        customMcpServerId: { $in: [...serverIds] },
      },
      { projection: { customMcpServerId: 1, reconnectRequiredAt: 1 } },
    )
    .toArray()

  for (const doc of docs) {
    if (!doc.customMcpServerId) continue
    statuses.set(doc.customMcpServerId, doc.reconnectRequiredAt ? 'expired' : 'connected')
  }

  return statuses
}

export async function personalCustomMcpToken(
  userId: string,
  teamId: string,
  serverId: string,
): Promise<{ status: 'connected'; token: string } | { status: 'not_signed_in' | 'expired' }> {
  const doc = await personalCredentials().findOne({
    userId,
    provider: CUSTOM_MCP_PROVIDER,
    teamId,
    customMcpServerId: serverId,
  })

  if (!doc) return { status: 'not_signed_in' }
  const current = await personalTokenOf(doc)

  return current ? { status: 'connected', token: current.token } : { status: 'expired' }
}
