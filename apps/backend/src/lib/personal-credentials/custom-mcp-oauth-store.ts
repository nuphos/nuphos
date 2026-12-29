import { parseObjectId } from '@/lib/objectid'
import { CUSTOM_MCP_PROVIDER, personalCredentialPendingOAuth, personalCredentials } from '@/models'

import { personalTokenOf } from './handout'
import { revokeQuietly } from './revoke'

export type CustomMcpOAuthStatus = 'not_signed_in' | 'connected' | 'expired'

export type CustomMcpOAuthTokenResult =
  | { status: 'connected'; token: string; account: string }
  | { status: 'not_signed_in' | 'expired' | 'unavailable' }

/** The server a pending sign-in is for, so that a refused callback can name it. Read it before
 *  staging, which consumes the pending sign-in even when it then fails. */
export async function customMcpServerOfState(state: string): Promise<string | undefined> {
  const pending = await personalCredentialPendingOAuth().findOne({
    _id: state,
    provider: CUSTOM_MCP_PROVIDER,
  })

  return pending?.customMcpServerId
}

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

/** Deletes and best-effort revokes every member's grants and pending OAuth rows for one server. */
export async function revokeAllGrantsForCustomMcpServer(
  teamId: string,
  serverId: string,
): Promise<void> {
  const filter = {
    provider: CUSTOM_MCP_PROVIDER,
    teamId,
    customMcpServerId: serverId,
  }
  const [docs] = await Promise.all([
    personalCredentials().find(filter).toArray(),
    personalCredentialPendingOAuth().deleteMany(filter),
  ])

  if (docs.length === 0) return
  await personalCredentials().deleteMany(filter)
  await Promise.all(docs.map((doc) => revokeQuietly(doc)))
}

export async function customMcpOAuthStatuses(
  userId: string,
  teamId: string,
  servers: readonly { id: string; url: string }[],
): Promise<Map<string, CustomMcpOAuthStatus>> {
  const statuses = new Map<string, CustomMcpOAuthStatus>()

  if (servers.length === 0) return statuses
  const urlById = new Map(servers.map((server) => [server.id, server.url]))
  const docs = await personalCredentials()
    .find(
      {
        userId,
        provider: CUSTOM_MCP_PROVIDER,
        teamId,
        customMcpServerId: { $in: [...urlById.keys()] },
      },
      { projection: { customMcpServerId: 1, customMcpServerUrl: 1, reconnectRequiredAt: 1 } },
    )
    .toArray()

  for (const doc of docs) {
    if (!doc.customMcpServerId) continue
    if (doc.customMcpServerUrl !== urlById.get(doc.customMcpServerId)) {
      continue
    }
    statuses.set(doc.customMcpServerId, doc.reconnectRequiredAt ? 'expired' : 'connected')
  }

  return statuses
}

export async function personalCustomMcpToken(
  userId: string,
  teamId: string,
  serverId: string,
  expectedUrl: string,
): Promise<CustomMcpOAuthTokenResult> {
  const doc = await personalCredentials().findOne({
    userId,
    provider: CUSTOM_MCP_PROVIDER,
    teamId,
    customMcpServerId: serverId,
  })

  if (!doc || doc.customMcpServerUrl !== expectedUrl) return { status: 'not_signed_in' }
  if (!doc.encryptedAccessToken || doc.reconnectRequiredAt) return { status: 'expired' }
  const expired =
    doc.accessTokenExpiresAt !== null &&
    doc.accessTokenExpiresAt.getTime() - 5 * 60_000 <= Date.now()

  if (expired && !doc.encryptedRefreshToken) return { status: 'expired' }
  const current = await personalTokenOf(doc)

  if (current) return { status: 'connected', token: current.token, account: current.account }
  const latest = await personalCredentials().findOne(
    { _id: doc._id },
    { projection: { reconnectRequiredAt: 1 } },
  )

  return { status: latest?.reconnectRequiredAt ? 'expired' : 'unavailable' }
}
