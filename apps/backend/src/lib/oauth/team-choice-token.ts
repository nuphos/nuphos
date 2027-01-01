// ─── Team-choice continuation (email sign-in before the grant is issued) ───
//
// After an email code proves the person (without two-factor), the consent page
// must ask which teams to allow once their teams are known. This signed token
// carries that established sign-in across the team-choice step; it is bound to
// the person, the OAuth client, and the original approval time, and expires
// shortly. A token from one client cannot finish another client's request.

import { createHmac } from 'node:crypto'

import { config } from '@/config'

import { safeEqualStr } from './tokens'

type TeamChoiceClaims = {
  sub: string
  client_id: string
  exp: number
  approved_at: number
  from: 'mcp-team-choice'
}

function jwtSecret(): string {
  const secret = config.auth.jwtSecret

  if (!secret) throw new Error('NUPHOS_JWT_SECRET / JWT_SECRET_KEY is required to issue MCP tokens')

  return secret
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

function signClaims(claims: object): string {
  const payload = b64url(JSON.stringify(claims))
  const signature = createHmac('sha256', jwtSecret()).update(payload).digest('base64url')

  return `${payload}.${signature}`
}

function signedClaims(token: string, from: string): Record<string, unknown> | null {
  const parts = token.split('.')

  if (parts.length !== 2) return null
  const [payload, signature] = parts

  if (!payload || !signature) return null
  const expected = createHmac('sha256', jwtSecret()).update(payload).digest('base64url')

  if (!safeEqualStr(expected, signature)) return null

  let claims: unknown

  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!claims || typeof claims !== 'object' || (claims as { from?: unknown }).from !== from)
    return null

  return claims as Record<string, unknown>
}

export function signTeamChoiceToken(params: {
  userId: string
  clientId: string
  approvedAt: Date
  ttlSec: number
}): string {
  const claims: TeamChoiceClaims = {
    sub: params.userId,
    client_id: params.clientId,
    exp: Math.floor(Date.now() / 1000) + params.ttlSec,
    approved_at: params.approvedAt.getTime(),
    from: 'mcp-team-choice',
  }

  return signClaims(claims)
}

/** The person and approval time a live team-choice continuation was issued for. */
export function verifyTeamChoiceToken(
  token: string,
  clientId: string,
): { userId: string; approvedAt: Date } | null {
  const claims = signedClaims(token, 'mcp-team-choice')

  if (!claims) return null
  if (typeof claims.sub !== 'string' || !claims.sub) return null
  if (claims.client_id !== clientId) return null
  if (typeof claims.exp !== 'number' || claims.exp < Math.floor(Date.now() / 1000)) return null
  if (typeof claims.approved_at !== 'number' || !Number.isFinite(claims.approved_at)) return null

  return { userId: claims.sub, approvedAt: new Date(claims.approved_at) }
}
