import { openConnection, renewConnection } from '@/lib/oauth/connections'
import { normalizeScope, scopeCovers } from '@/lib/oauth/metadata'
import {
  authCodeApprovedAt,
  consumeAuthCode,
  consumeRefreshToken,
  findRefreshToken,
  getGrantUser,
  issueRefreshToken,
  refreshTokenApprovedAt,
  refreshTokenIssuedAt,
} from '@/lib/oauth/store'
import {
  exchangeConversationToken,
  JWT_TOKEN_TYPE,
  TOKEN_EXCHANGE_GRANT,
} from '@/lib/oauth/token-exchange'
import { signAccessToken, verifyPkceS256 } from '@/lib/oauth/tokens'
import { ACCESS_TOKEN_TTL_SEC, baseUrl } from '@/routes/oauth/shared'

import type { Router } from '@/routes/registry/router'
import type { Context } from 'hono'
import type { BlankEnv } from 'hono/types'

// ─── Token endpoint ─────────────────────────────────────────────────────────

function tokenError(c: Context, error: string, description: string) {
  return c.json({ error, error_description: description }, 400)
}

export function registerOauthTokenRoute(router: Router<'/oauth', BlankEnv>) {
  router.handle('oauth.tokenExchange', async (c) => {
    // RFC 6749 §5.1: responses carrying tokens must not be cached.
    c.header('Cache-Control', 'no-store')
    c.header('Pragma', 'no-cache')
    // `all` keeps repeated fields (RFC 8693 `resource`) as arrays.
    const form = await c.req.parseBody({ all: true })
    // A repeated single-valued field keeps its last value, as before `all`.
    const get = (k: string) => {
      const value = form[k]
      const last = Array.isArray(value) ? value.at(-1) : value

      return typeof last === 'string' ? last : ''
    }
    const grantType = get('grant_type')

    if (grantType === TOKEN_EXCHANGE_GRANT) {
      const raw = form.resource
      const resources = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter(
        (value): value is string => typeof value === 'string',
      )
      const result = await exchangeConversationToken({
        subjectToken: get('subject_token'),
        subjectTokenType: get('subject_token_type'),
        resources,
        audience: get('audience') || undefined,
        teamId: get('team_id') || undefined,
        expiresIn: get('expires_in') || undefined,
        actor: get('actor') || undefined,
      })

      if (!result.ok) {
        return c.json({ error: result.error, error_description: result.description }, result.status)
      }

      return c.json({
        access_token: result.accessToken,
        issued_token_type: JWT_TOKEN_TYPE,
        token_type: 'Bearer',
        expires_in: result.expiresIn,
      })
    }

    if (grantType === 'authorization_code') {
      const code = get('code')
      const clientId = get('client_id')
      const redirectUri = get('redirect_uri')
      const codeVerifier = get('code_verifier')

      if (!code || !clientId || !redirectUri || !codeVerifier) {
        return tokenError(
          c,
          'invalid_request',
          'Missing code, client_id, redirect_uri, or code_verifier',
        )
      }

      const record = await consumeAuthCode(code)

      if (!record) return tokenError(c, 'invalid_grant', 'Authorization code is invalid or expired')
      if (record.clientId !== clientId) return tokenError(c, 'invalid_grant', 'client_id mismatch')
      if (record.redirectUri !== redirectUri)
        return tokenError(c, 'invalid_grant', 'redirect_uri mismatch')
      if (!verifyPkceS256(codeVerifier, record.codeChallenge)) {
        return tokenError(c, 'invalid_grant', 'PKCE verification failed')
      }
      // Like a session, a grant ends with its account: deleted, or signed out
      // everywhere (a password or two-factor reset) since it was approved.
      const approvedAt = authCodeApprovedAt(record)

      if (!(await getGrantUser(record.userId, approvedAt))) {
        return tokenError(c, 'invalid_grant', 'Authorization code is no longer valid')
      }
      const grantId = await openConnection({
        userId: record.userId,
        clientId: record.clientId,
        redirectUri: record.redirectUri,
        approvedAt,
      })

      if (!grantId) {
        return tokenError(c, 'invalid_grant', 'Authorization code is no longer valid')
      }

      const accessToken = signAccessToken({
        userId: record.userId,
        clientId: record.clientId,
        grantId,
        resource: record.resource,
        issuer: baseUrl(),
        scope: record.scope,
        teamIds: record.teamIds,
        approvedAt,
        ttlSec: ACCESS_TOKEN_TTL_SEC,
      })
      const refreshToken = await issueRefreshToken({
        clientId: record.clientId,
        userId: record.userId,
        grantId,
        scope: record.scope,
        teamIds: record.teamIds,
        resource: record.resource,
        approvedAt,
      })

      return c.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: refreshToken,
        scope: record.scope,
      })
    }

    if (grantType === 'refresh_token') {
      const clientId = get('client_id')
      const refreshToken = get('refresh_token')

      if (!clientId || !refreshToken) {
        return tokenError(c, 'invalid_request', 'Missing client_id or refresh_token')
      }
      // Check the client and requested scope before consuming: an invalid_scope or
      // client mismatch must leave the refresh token usable for a corrected retry.
      const found = await findRefreshToken(refreshToken)

      if (!found) return tokenError(c, 'invalid_grant', 'Refresh token is invalid or expired')
      if (found.clientId !== clientId) return tokenError(c, 'invalid_grant', 'client_id mismatch')
      const requestedScope = get('scope')
      let scope = found.scope

      if (requestedScope) {
        const normalized = normalizeScope(requestedScope)

        if (!normalized || !scopeCovers(found.scope, normalized)) {
          return tokenError(c, 'invalid_scope', 'Requested scope is invalid or exceeds the grant')
        }
        scope = normalized
      }
      if (found.expiresAt.getTime() < Date.now()) {
        await consumeRefreshToken(refreshToken)

        return tokenError(c, 'invalid_grant', 'Refresh token is invalid or expired')
      }
      const record = await consumeRefreshToken(refreshToken)

      if (!record) return tokenError(c, 'invalid_grant', 'Refresh token is invalid or expired')
      const approvedAt = refreshTokenApprovedAt(record)

      if (!(await getGrantUser(record.userId, approvedAt))) {
        return tokenError(c, 'invalid_grant', 'Refresh token is no longer valid')
      }
      const grantId = await renewConnection({
        userId: record.userId,
        clientId: record.clientId,
        grantId: record.grantId,
        issuedAt: refreshTokenIssuedAt(record),
      })

      // Disconnected, even if only after this request spent the token.
      if (!grantId) return tokenError(c, 'invalid_grant', 'Refresh token is no longer valid')

      const accessToken = signAccessToken({
        userId: record.userId,
        clientId: record.clientId,
        grantId,
        resource: record.resource,
        issuer: baseUrl(),
        scope,
        teamIds: record.teamIds,
        approvedAt,
        ttlSec: ACCESS_TOKEN_TTL_SEC,
      })
      // Rotate: issue a fresh refresh token, invalidating the consumed one.
      const rotated = await issueRefreshToken({
        clientId: record.clientId,
        userId: record.userId,
        grantId,
        scope,
        teamIds: record.teamIds,
        resource: record.resource,
        approvedAt,
      })

      return c.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: rotated,
        scope,
      })
    }

    return tokenError(c, 'unsupported_grant_type', `Unsupported grant_type: ${grantType}`)
  })
}
