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

import { ObjectId } from 'mongodb'

import { db } from '@/lib/db'
import { users } from '@/lib/identity/shared'
import { isLoopbackHost } from '@/routes/oauth/shared'

import {
  authCodesIssuedBy,
  getClient,
  mcpAuthCodes,
  mcpRefreshTokens,
  REFRESH_TOKEN_TTL_MS,
  refreshTokensIssuedBy,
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
  /** When it was last ended. Stays after a new sign-in: an approval from before it stays refused. */
  lastEndedAt: Date | null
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
const DAY_SEC = 24 * 60 * 60

const connectionId = (userId: string, clientId: string) => `${userId}:${clientId}`
const expiryFrom = (now: Date) => new Date(now.getTime() + REFRESH_TOKEN_TTL_MS)
const isDuplicateKey = (error: unknown) => (error as { code?: number }).code === 11000

/** Where a client signs in from: `localhost` for any loopback address. */
export function hostOf(redirectUri: string): string | null {
  if (!URL.canParse(redirectUri)) return null
  const { hostname } = new URL(redirectUri)

  return isLoopbackHost(hostname) ? 'localhost' : hostname
}

/**
 * Records a finished sign-in and returns the grant its tokens belong to. Null
 * when the connection was ended after the sign-in was approved, even if the
 * person has signed the tool in again since.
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
    const live = await mcpConnections().findOneAndUpdate(
      {
        _id,
        endedAt: null,
        $or: [{ lastEndedAt: null }, { lastEndedAt: { $lt: params.approvedAt } }],
      },
      { $set: used },
    )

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
        lastEndedAt: null,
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
        lastEndedAt: null,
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
      .catch(() => undefined)
  }

  return true
}

/**
 * Ends the person's connection to one client: its codes, refresh tokens and
 * access tokens stop working now. False when there was none.
 */
export async function endConnection(userId: string, clientId: string): Promise<boolean> {
  const known =
    (await getClient(clientId)) ??
    (await mcpRefreshTokens().findOne({ userId, clientId })) ??
    (await mcpConnections().findOne({ _id: connectionId(userId, clientId) }))

  if (!known) return false
  const now = new Date()
  // First, so a request that already spent its code or refresh token is refused.
  const previous = await mcpConnections().findOneAndUpdate(
    { _id: connectionId(userId, clientId) },
    {
      $set: { endedAt: now, lastEndedAt: now, expiresAt: expiryFrom(now) },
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
  // Only what was issued by then: the person may already be signing the tool in again.
  const [, tokens] = await Promise.all([
    mcpAuthCodes().deleteMany(authCodesIssuedBy(userId, clientId, now)),
    mcpRefreshTokens().deleteMany(refreshTokensIssuedBy(userId, clientId, now)),
  ])

  return (previous !== null && !previous.endedAt) || tokens.deletedCount > 0
}

/**
 * Ends every connection the user has, for signing out other devices and "sign out
 * everywhere". For the latter, access tokens without a grant are also refused by
 * their `auth_time` (routes/mcp.ts).
 */
export async function revokeAllMcpOAuthGrants(userId: string): Promise<void> {
  const now = new Date()

  // Also covers a sign-in that stores its record or tokens after the cleanup below.
  await users().updateOne({ _id: new ObjectId(userId) }, { $max: { mcpDisconnectedAt: now } })
  await mcpConnections().updateMany(
    { userId, endedAt: null },
    { $set: { endedAt: now, lastEndedAt: now, expiresAt: expiryFrom(now) } },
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
