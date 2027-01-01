// Storage for the Nuphos MCP OAuth server: dynamically-registered clients,
// single-use authorization codes, and refresh tokens. Codes and refresh tokens
// are keyed by their SHA-256 hash (the _id), so the stored value is never a
// usable credential and single-use consumption is an indexed deleteOne.

import { db } from '@/lib/db'
import { getNuphosUserForCredential } from '@/lib/identity'

import { normalizeTeamIds } from './team-ids'
import { generateOpaqueToken, hashToken } from './tokens'

import type { Collection } from 'mongodb'

// ─── Registered clients (RFC 7591 Dynamic Client Registration) ──────────────

export type McpOAuthClient = {
  _id: string // client_id (public identifier)
  clientName: string | null
  redirectUris: string[]
  scope: string
  createdAt: Date
}

export const mcpOAuthClients = (): Collection<McpOAuthClient> =>
  db().collection<McpOAuthClient>('mcp_oauth_clients')

export async function registerClient(params: {
  clientName: string | null
  redirectUris: string[]
  scope: string
}): Promise<McpOAuthClient> {
  const client: McpOAuthClient = {
    _id: `mcp_${generateOpaqueToken()}`,
    clientName: params.clientName,
    redirectUris: params.redirectUris,
    scope: params.scope,
    createdAt: new Date(),
  }

  await mcpOAuthClients().insertOne(client)

  return client
}

export async function getClient(clientId: string): Promise<McpOAuthClient | null> {
  return mcpOAuthClients().findOne({ _id: clientId })
}

// ─── Authorization codes (short-lived, single-use, PKCE-bound) ──────────────

export type McpAuthCode = {
  _id: string // hashToken(code)
  clientId: string
  userId: string
  redirectUri: string
  codeChallenge: string
  scope: string
  teamIds?: string[]
  resource: string
  approvedAt?: Date
  expiresAt: Date
}

export const mcpAuthCodes = (): Collection<McpAuthCode> =>
  db().collection<McpAuthCode>('mcp_oauth_auth_codes')

const AUTH_CODE_TTL_MS = 5 * 60 * 1000

// Mints an authorization code, stores only its hash, and returns the plaintext
// code for the redirect.
export async function issueAuthCode(params: {
  clientId: string
  userId: string
  redirectUri: string
  codeChallenge: string
  scope: string
  teamIds?: string[]
  resource: string
  approvedAt: Date
}): Promise<string> {
  const code = generateOpaqueToken()
  const teamIds = normalizeTeamIds(params.teamIds)

  await mcpAuthCodes().insertOne({
    _id: hashToken(code),
    clientId: params.clientId,
    userId: params.userId,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    scope: params.scope,
    ...(teamIds.length ? { teamIds } : {}),
    resource: params.resource,
    approvedAt: params.approvedAt,
    expiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS),
  })

  return code
}

// Atomically consumes a code (single-use). Returns the record if it existed and
// had not expired, else null.
export async function consumeAuthCode(code: string): Promise<McpAuthCode | null> {
  const record = await mcpAuthCodes().findOneAndDelete({ _id: hashToken(code) })

  if (!record) return null
  if (record.expiresAt.getTime() < Date.now()) return null

  return record
}

// When the person approved the grant. Codes and tokens issued from it keep this
// time. Rows stored without it were issued their TTL before they expire.
export function authCodeApprovedAt(record: McpAuthCode): Date {
  return record.approvedAt ?? new Date(record.expiresAt.getTime() - AUTH_CODE_TTL_MS)
}

/**
 * The user behind a grant, unless signed out everywhere, or out of every
 * connected app, since it was approved. Those times are compared in whole
 * seconds, so an approval within the same second is refused too.
 */
export function getGrantUser(userId: string, approvedAt: Date) {
  const second = new Date(Math.floor(approvedAt.getTime() / 1000) * 1000)

  return getNuphosUserForCredential(userId, new Date(approvedAt.getTime() - 1000), {
    mcpDisconnectedAt: { $not: { $gte: second } },
  })
}

/** The person's codes for one client that were issued by `cutoff`. */
export const authCodesIssuedBy = (userId: string, clientId: string, cutoff: Date) => ({
  userId,
  clientId,
  expiresAt: { $lte: new Date(cutoff.getTime() + AUTH_CODE_TTL_MS) },
})

// ─── Refresh tokens (rotated on use) ────────────────────────────────────────

export type McpRefreshToken = {
  _id: string // hashToken(token)
  clientId: string
  userId: string
  /** The connection's grant (connections.ts); absent on tokens from before it was recorded. */
  grantId?: string
  scope: string
  teamIds?: string[]
  resource: string
  approvedAt?: Date
  expiresAt: Date
}

export const mcpRefreshTokens = (): Collection<McpRefreshToken> =>
  db().collection<McpRefreshToken>('mcp_oauth_refresh_tokens')

export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000

export async function issueRefreshToken(params: {
  clientId: string
  userId: string
  grantId: string
  scope: string
  teamIds?: string[]
  resource: string
  approvedAt: Date
}): Promise<string> {
  const token = generateOpaqueToken()
  const teamIds = normalizeTeamIds(params.teamIds)

  await mcpRefreshTokens().insertOne({
    _id: hashToken(token),
    clientId: params.clientId,
    userId: params.userId,
    grantId: params.grantId,
    scope: params.scope,
    ...(teamIds.length ? { teamIds } : {}),
    resource: params.resource,
    approvedAt: params.approvedAt,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
  })

  return token
}

// Atomically consumes a refresh token (rotation). Returns the record if valid.
export async function consumeRefreshToken(token: string): Promise<McpRefreshToken | null> {
  const record = await mcpRefreshTokens().findOneAndDelete({ _id: hashToken(token) })

  if (!record) return null
  if (record.expiresAt.getTime() < Date.now()) return null

  return record
}

/** The stored refresh token for opaque `token`, even when expired. */
export async function findRefreshToken(token: string): Promise<McpRefreshToken | null> {
  return mcpRefreshTokens().findOne({ _id: hashToken(token) })
}

export function refreshTokenIssuedAt(record: McpRefreshToken): Date {
  return new Date(record.expiresAt.getTime() - REFRESH_TOKEN_TTL_MS)
}

export function refreshTokenApprovedAt(record: McpRefreshToken): Date {
  return record.approvedAt ?? refreshTokenIssuedAt(record)
}

/** The person's refresh tokens for one client that were issued by `cutoff`. */
export const refreshTokensIssuedBy = (userId: string, clientId: string, cutoff: Date) => ({
  userId,
  clientId,
  expiresAt: { $lte: new Date(cutoff.getTime() + REFRESH_TOKEN_TTL_MS) },
})

// TTL indexes so expired codes/tokens are reaped by Mongo, and a userId
// index for revoking them all.
export async function setupMcpOAuthIndexes(): Promise<void> {
  await mcpAuthCodes().createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'mcp_oauth_auth_codes_ttl' },
  )
  await mcpRefreshTokens().createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'mcp_oauth_refresh_tokens_ttl' },
  )
  await mcpAuthCodes().createIndex({ userId: 1 }, { name: 'mcp_oauth_auth_codes_user' })
  await mcpRefreshTokens().createIndex({ userId: 1 }, { name: 'mcp_oauth_refresh_tokens_user' })
}
