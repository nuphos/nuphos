// The AI tools a person connected over MCP: one record per person and OAuth
// client, however many times that client signed in.
//
// The record decides whether the client's tokens still work. Each token names
// the grant it was issued under, and disconnecting ends that grant for good: a
// token issued by a request that was already running is refused too. An ended
// record is kept until every token from before it has expired.
//
// Tokens issued before these records existed (or by a backend that does not know
// them yet) name no grant. They work while the connection was never ended, and
// after a new sign-in only if they were issued since.

import { randomUUID } from 'node:crypto'

import { db } from '@/lib/db'
import { isLoopbackHost } from '@/routes/oauth/shared'

import {
  getClient,
  mcpAuthCodes,
  mcpOAuthClients,
  mcpRefreshTokens,
  REFRESH_TOKEN_TTL_MS,
} from './store'

import type { Collection } from 'mongodb'

export type McpConnection = {
  _id: string // connectionId(userId, clientId)
  userId: string
  clientId: string
  grantId: string
  /** Null when the client connected before connections were recorded. */
  connectedAt: Date | null
  lastUsedAt: Date
  /** Host of the redirect URI the person approved, `localhost` for any loopback one. */
  redirectHost: string | null
  /** Set when the connection was ended; cleared when the person signs the tool in again. */
  endedAt: Date | null
  /** That later sign-in. Tokens without a grant from before it stay refused. */
  reopenedAt: Date | null
  expiresAt: Date
}

/** What a token says about the connection it belongs to. */
export type McpGrantRef = {
  userId: string
  clientId: string
  grantId?: string
  issuedAt: Date
}

export const mcpConnections = (): Collection<McpConnection> =>
  db().collection<McpConnection>('mcp_oauth_connections')

const TOUCH_RESOLUTION_MS = 5 * 60 * 1000
const LIST_LIMIT = 200
const DAY_SEC = 24 * 60 * 60

const connectionId = (userId: string, clientId: string) => `${userId}:${clientId}`
const expiryFrom = (now: Date) => new Date(now.getTime() + REFRESH_TOKEN_TTL_MS)
const isDuplicateKey = (error: unknown) => (error as { code?: number }).code === 11000

function hostOf(redirectUri: string): string | null {
  if (!URL.canParse(redirectUri)) return null
  const { hostname } = new URL(redirectUri)

  return isLoopbackHost(hostname) ? 'localhost' : hostname
}

/** Where a client signs in from, when its registration leaves only one answer. */
function registeredHost(redirectUris: string[]): string | null {
  const hosts = new Set(redirectUris.map(hostOf))

  return hosts.size === 1 ? [...hosts][0]! : null
}

/**
 * Records a finished sign-in and returns the grant its tokens belong to. Null
 * when the connection was ended after the sign-in was approved.
 */
export async function openConnection(params: {
  userId: string
  clientId: string
  redirectUri: string
  approvedAt: Date
}): Promise<string | null> {
  const { userId, clientId } = params
  const _id = connectionId(userId, clientId)
  const now = new Date()
  const used = {
    lastUsedAt: now,
    expiresAt: expiryFrom(now),
    redirectHost: hostOf(params.redirectUri),
  }

  // The second pass finds what a concurrent sign-in inserted during the first.
  for (let attempt = 0; attempt < 2; attempt++) {
    const live = await mcpConnections().findOneAndUpdate({ _id, endedAt: null }, { $set: used })

    if (live) {
      // Connected before connections were recorded: this is its first known sign-in.
      if (!live.connectedAt) {
        await mcpConnections().updateOne(
          { _id, grantId: live.grantId, connectedAt: null },
          { $set: { connectedAt: now } },
        )
      }

      return live.grantId
    }
    const grantId = randomUUID()
    const reopened = await mcpConnections().findOneAndUpdate(
      { _id, endedAt: { $lt: params.approvedAt } },
      { $set: { ...used, grantId, connectedAt: now, reopenedAt: now, endedAt: null } },
    )

    if (reopened) return grantId
    try {
      await mcpConnections().insertOne({
        _id,
        userId,
        clientId,
        grantId,
        connectedAt: now,
        endedAt: null,
        reopenedAt: null,
        ...used,
      })

      return grantId
    } catch (error) {
      if (!isDuplicateKey(error)) throw error
    }
  }

  return null
}

/**
 * Extends the connection a refresh token belongs to and returns its grant, or
 * null when it was ended. A token from before connections were recorded gets
 * its record here.
 */
export async function renewConnection(ref: McpGrantRef): Promise<string | null> {
  const { userId, clientId } = ref
  const _id = connectionId(userId, clientId)
  const now = new Date()
  const used = { lastUsedAt: now, expiresAt: expiryFrom(now) }

  if (ref.grantId) {
    const live = await mcpConnections().findOneAndUpdate(
      { _id, endedAt: null, grantId: ref.grantId },
      { $set: used },
    )

    return live?.grantId ?? null
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const live = await mcpConnections().findOneAndUpdate(
      {
        _id,
        endedAt: null,
        $or: [{ reopenedAt: null }, { reopenedAt: { $lte: ref.issuedAt } }],
      },
      { $set: used },
    )

    if (live) return live.grantId
    const grantId = randomUUID()

    try {
      await mcpConnections().insertOne({
        _id,
        userId,
        clientId,
        grantId,
        connectedAt: null,
        redirectHost: null,
        endedAt: null,
        reopenedAt: null,
        ...used,
      })

      return grantId
    } catch (error) {
      if (!isDuplicateKey(error)) throw error
    }
  }

  return null
}

/** Whether an access token's connection still stands. Records the use unless `touch` is false. */
export async function isConnectionLive(ref: McpGrantRef, touch = true): Promise<boolean> {
  const _id = connectionId(ref.userId, ref.clientId)
  const doc = await mcpConnections().findOne({ _id })

  if (!doc) return !ref.grantId
  if (doc.endedAt) return false
  if (ref.grantId ? doc.grantId !== ref.grantId : doc.reopenedAt && ref.issuedAt < doc.reopenedAt) {
    return false
  }
  const now = new Date()

  if (touch && now.getTime() - doc.lastUsedAt.getTime() >= TOUCH_RESOLUTION_MS) {
    // Best effort: a missed write only leaves "last used" a little behind.
    void mcpConnections()
      .updateOne({ _id, grantId: doc.grantId }, { $max: { lastUsedAt: now } })
      .catch(() => {})
  }

  return true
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
    tokens.map((token) => [
      token._id,
      new Date(token.expiresAt.getTime() - REFRESH_TOKEN_TTL_MS),
    ]),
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

/**
 * Ends the person's connection to one client: its codes, refresh tokens and
 * access tokens stop working now. False when there was none.
 */
export async function endConnection(userId: string, clientId: string): Promise<boolean> {
  const known =
    (await getClient(clientId)) ?? (await mcpRefreshTokens().findOne({ userId, clientId }))

  if (!known) return false
  const now = new Date()
  // First, so a request that already spent its code or refresh token is refused.
  const previous = await mcpConnections().findOneAndUpdate(
    { _id: connectionId(userId, clientId) },
    {
      $set: { endedAt: now, expiresAt: expiryFrom(now) },
      $setOnInsert: {
        userId,
        clientId,
        grantId: randomUUID(),
        connectedAt: null,
        lastUsedAt: now,
        redirectHost: null,
        reopenedAt: null,
      },
    },
    { upsert: true, returnDocument: 'before' },
  )
  const [, tokens] = await Promise.all([
    mcpAuthCodes().deleteMany({ userId, clientId }),
    mcpRefreshTokens().deleteMany({ userId, clientId }),
  ])

  return (previous !== null && !previous.endedAt) || tokens.deletedCount > 0
}

/**
 * Ends every connection the user has, for "sign out everywhere". Access tokens
 * without a grant are refused by their `iat` (routes/mcp.ts).
 */
export async function revokeAllMcpOAuthGrants(userId: string): Promise<void> {
  const now = new Date()

  await mcpConnections().updateMany(
    { userId, endedAt: null },
    { $set: { endedAt: now, expiresAt: expiryFrom(now) } },
  )
  await Promise.all([
    mcpAuthCodes().deleteMany({ userId }),
    mcpRefreshTokens().deleteMany({ userId }),
  ])
}

export async function setupMcpConnectionIndexes(): Promise<void> {
  await mcpConnections().createIndex({ userId: 1 }, { name: 'mcp_oauth_connections_user' })
  // A day later than the tokens, so a record never goes before the last token it decides on.
  await mcpConnections().createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: DAY_SEC, name: 'mcp_oauth_connections_ttl' },
  )
}
