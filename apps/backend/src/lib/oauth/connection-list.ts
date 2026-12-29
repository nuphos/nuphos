// What a person sees of the AI tools they connected over MCP (connections.ts).

import { hostOf, mcpConnections } from './connections'
import { mcpOAuthClients, mcpRefreshTokens, REFRESH_TOKEN_TTL_MS } from './store'

const LIST_LIMIT = 200

/** Where a client signs in from, when its registration leaves only one answer. */
function registeredHost(redirectUris: string[]): string | null {
  const [host, ...others] = new Set(redirectUris.map(hostOf))

  return others.length === 0 ? (host ?? null) : null
}

/** The person's connected tools, most recently used first. */
export async function listConnections(userId: string) {
  const now = new Date()
  const [records, tokens] = await Promise.all([
    mcpConnections().find({ userId }).toArray(),
    // Tokens without a grant: a connection with no record yet, or one renewed
    // by a backend that does not know the records.
    mcpRefreshTokens()
      .aggregate<{ _id: string; expiresAt: Date }>([
        { $match: { userId, grantId: { $exists: false }, expiresAt: { $gt: now } } },
        { $group: { _id: '$clientId', expiresAt: { $max: '$expiresAt' } } },
      ])
      .toArray(),
  ])
  const renewedAt = new Map(
    tokens.map((token) => [token._id, new Date(token.expiresAt.getTime() - REFRESH_TOKEN_TTL_MS)]),
  )
  const recorded = new Set(records.map((record) => record.clientId))
  const rows = [
    ...records
      .filter((r) => !r.endedAt && (r.expiresAt > now || renewedAt.has(r.clientId)))
      .map((r) => {
        const renewed = renewedAt.get(r.clientId)

        return {
          clientId: r.clientId,
          connectedAt: r.connectedAt,
          lastUsedAt: renewed && renewed > r.lastUsedAt ? renewed : r.lastUsedAt,
          redirectHost: r.redirectHost,
        }
      }),
    ...[...renewedAt]
      .filter(([clientId]) => !recorded.has(clientId))
      .map(([clientId, lastUsedAt]) => ({
        clientId,
        connectedAt: null,
        lastUsedAt,
        redirectHost: null,
      })),
  ]
    .sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime())
    .slice(0, LIST_LIMIT)
  const clients = new Map(
    (
      await mcpOAuthClients()
        .find({ _id: { $in: rows.map((row) => row.clientId) } })
        .toArray()
    ).map((client) => [client._id, client]),
  )

  return rows.map((row) => {
    const client = clients.get(row.clientId)
    const host = row.redirectHost ?? registeredHost(client?.redirectUris ?? [])

    return {
      id: row.clientId,
      name: client?.clientName ?? null,
      /** The tool signs in on the computer it runs on, so `host` says nothing. */
      local: host === 'localhost',
      host: host === 'localhost' ? null : host,
      connectedAt: row.connectedAt?.toISOString() ?? null,
      lastUsedAt: row.lastUsedAt.toISOString(),
    }
  })
}
