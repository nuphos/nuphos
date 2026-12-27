import { createHash, randomBytes } from 'node:crypto'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { pinnedFetch } from '@/lib/net/safe-outbound'
import { personalCredentialPendingOAuth, personalCredentials } from '@/models'

import { callbackUrl, notConfigured } from './exchange'
import { personalTokenOf } from './handout'
import {
  buildOAuth21AuthorizeUrl,
  clearCachedOAuth21Client,
  discoverOAuth21Metadata,
  exchangeOAuth21Code,
  generatePkce,
  OAuth21UpstreamError,
  pickTokenAuthMethod,
  registerOAuth21Client,
} from './oauth21'
import { open, seal } from './seal'

import type { OAuth21Fetch } from './oauth21'
import type { PersonalCredentialPendingOAuth, PersonalOAuth21Metadata } from '@/models'

export const ROBINHOOD_MCP_URL = 'https://agent.robinhood.com/mcp/trading'
const PENDING_TTL_MS = 10 * 60 * 1000

const trimSlash = (value: string): string => {
  let end = value.length

  while (end > 0 && value[end - 1] === '/') end -= 1

  return value.slice(0, end)
}

export type RobinhoodTokenResult =
  | { status: 'connected'; token: string; login: string; account: string }
  | { status: 'not_connected' | 'reconnect_required' | 'unavailable' }

export type RobinhoodOAuthDeps = {
  fetch?: OAuth21Fetch
  mcpUrl?: string
  enabled?: boolean
}

/**
 * Explicit opt-in kill switch (off by default everywhere, including self-hosted Compose/Railway
 * and local dev). Checked by OAuth start, credential listing, session attach, and the proxy.
 */
export function isRobinhoodMcpEnabled(): boolean {
  return config.agent.robinhoodMcpEnabled
}

function hasRobinhoodSealerKey(): boolean {
  return Boolean(
    config.byos.customMcp.encryptionKey ||
    config.byos.linode.encryptionKey ||
    config.byos.cloudflare.encryptionKey,
  )
}

function decodeJwtIdentity(accessToken: string): { sub?: string; label?: string } {
  const parts = accessToken.split('.')

  if (parts.length !== 3 || !parts[1]) return {}
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >
    const sub =
      typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : undefined
    const label = [payload.preferred_username, payload.email, payload.username, payload.name].find(
      (candidate): candidate is string =>
        typeof candidate === 'string' && candidate.trim().length > 0,
    )

    return { sub, label: label?.trim() }
  } catch {
    return {}
  }
}

function deriveRobinhoodIdentity(
  accessToken: string,
  userId: string,
): {
  providerUserId: string
  login: string
} {
  const decoded = decodeJwtIdentity(accessToken)
  const providerUserId =
    decoded.sub ?? `robinhood:${createHash('sha256').update(userId).digest('hex').slice(0, 16)}`

  return {
    providerUserId,
    login: decoded.label ?? 'Robinhood MCP',
  }
}

/** Starts a personal OAuth 2.1 + PKCE + DCR sign-in flow against Robinhood Trading MCP. */
export async function startRobinhoodOAuth(
  userId: string,
  deps: RobinhoodOAuthDeps = {},
): Promise<{ authorizeUrl: string; state: string }> {
  const enabled = deps.enabled ?? isRobinhoodMcpEnabled()
  const redirectUri = callbackUrl('robinhood')

  if (!enabled || !redirectUri || !hasRobinhoodSealerKey()) {
    throw notConfigured('robinhood')
  }
  const fetchFn = deps.fetch ?? pinnedFetch
  const mcpUrl = deps.mcpUrl ?? ROBINHOOD_MCP_URL
  const meta = await discoverOAuth21Metadata(mcpUrl, fetchFn).catch((error: unknown) => {
    // The shared discovery error tells a custom connector to switch to Static headers,
    // which Robinhood does not have: here it is Robinhood's side that is not answering.
    if (error instanceof AppError && error.code === 'oauth_metadata_not_found') {
      throw new AppError(
        502,
        'oauth_discovery_failed',
        'Robinhood Trading MCP did not publish OAuth 2.1 metadata, so sign-in is not available right now. Try again later.',
        error.details,
      )
    }
    throw error
  })

  if (!meta.registrationEndpoint) {
    throw new AppError(
      502,
      'oauth_dcr_unavailable',
      'Robinhood Trading MCP did not advertise dynamic client registration.',
    )
  }
  const clientId = await registerOAuth21Client(meta.registrationEndpoint, redirectUri, fetchFn)
  const tokenEndpointAuthMethod = pickTokenAuthMethod(false, meta.tokenEndpointAuthMethods)
  const { verifier, challenge } = generatePkce()
  const state = randomBytes(24).toString('base64url')
  const scopes = meta.scopesSupported?.length ? meta.scopesSupported : undefined
  const oauthPending: PersonalOAuth21Metadata & { redirectUri: string } = {
    issuer: meta.issuer,
    clientId,
    tokenEndpoint: meta.tokenEndpoint,
    ...(meta.revocationEndpoint ? { revocationEndpoint: meta.revocationEndpoint } : {}),
    ...(meta.registrationEndpoint ? { registrationEndpoint: meta.registrationEndpoint } : {}),
    tokenEndpointAuthMethod,
    ...(meta.resource ? { resource: meta.resource } : {}),
    ...(scopes ? { scopes } : {}),
    redirectUri,
  }

  await personalCredentialPendingOAuth().insertOne({
    _id: state,
    userId,
    provider: 'robinhood',
    oauthPending,
    encryptedCodeVerifier: seal('robinhood', verifier),
    expiresAt: new Date(Date.now() + PENDING_TTL_MS),
  })

  return {
    state,
    authorizeUrl: buildOAuth21AuthorizeUrl({
      authorizationEndpoint: meta.authorizationEndpoint,
      clientId,
      redirectUri,
      state,
      codeChallenge: challenge,
      scopes,
      resource: meta.resource,
    }),
  }
}

/** Exchanges the Robinhood OAuth 2.1 authorization code into a staged PersonalCredential payload. */
export async function exchangeRobinhoodGrant(
  pending: PersonalCredentialPendingOAuth,
  code: string,
  iss?: string,
  deps: RobinhoodOAuthDeps = {},
): Promise<NonNullable<PersonalCredentialPendingOAuth['staged']>> {
  if (!isRobinhoodMcpEnabled() || !pending.oauthPending || !pending.encryptedCodeVerifier) {
    throw notConfigured('robinhood')
  }
  if (
    iss &&
    pending.oauthPending.issuer &&
    trimSlash(iss) !== trimSlash(pending.oauthPending.issuer)
  ) {
    throw new AppError(400, 'oauth_issuer_mismatch', 'Authorization callback issuer did not match.')
  }
  const { redirectUri, ...oauthMeta } = pending.oauthPending
  const fetchFn = deps.fetch ?? pinnedFetch
  let tokens

  try {
    tokens = await exchangeOAuth21Code(
      {
        tokenEndpoint: oauthMeta.tokenEndpoint,
        clientId: oauthMeta.clientId,
        authMethod: oauthMeta.tokenEndpointAuthMethod,
        code,
        redirectUri,
        codeVerifier: open('robinhood', pending.encryptedCodeVerifier),
        resource: oauthMeta.resource,
      },
      fetchFn,
    )
  } catch (err) {
    if (
      err instanceof OAuth21UpstreamError &&
      err.oauthError === 'invalid_client' &&
      oauthMeta.registrationEndpoint
    ) {
      clearCachedOAuth21Client(oauthMeta.registrationEndpoint, redirectUri)
    }
    throw err
  }

  const identity = deriveRobinhoodIdentity(tokens.accessToken, pending.userId)

  return {
    providerUserId: identity.providerUserId,
    login: identity.login,
    oauth: oauthMeta,
    encryptedAccessToken: seal('robinhood', tokens.accessToken),
    encryptedRefreshToken: tokens.refreshToken ? seal('robinhood', tokens.refreshToken) : null,
    accessTokenExpiresAt: tokens.expiresAt,
  }
}

/** Resolves the owner's live Robinhood OAuth 2.1 access token with single-flight refresh. */
export async function personalRobinhoodToken(userId: string): Promise<RobinhoodTokenResult> {
  if (!isRobinhoodMcpEnabled()) return { status: 'not_connected' }
  const doc = await personalCredentials().findOne({ userId, provider: 'robinhood' })

  if (!doc) return { status: 'not_connected' }
  if (!doc.encryptedAccessToken || doc.reconnectRequiredAt) {
    return { status: 'reconnect_required' }
  }
  const expired =
    doc.accessTokenExpiresAt !== null &&
    doc.accessTokenExpiresAt.getTime() - 5 * 60_000 <= Date.now()

  if (expired && !doc.encryptedRefreshToken) return { status: 'reconnect_required' }
  const current = await personalTokenOf(doc)

  if (current)
    return {
      status: 'connected',
      token: current.token,
      login: current.login,
      account: current.account,
    }
  const latest = await personalCredentials().findOne(
    { _id: doc._id },
    { projection: { reconnectRequiredAt: 1 } },
  )

  return { status: latest?.reconnectRequiredAt ? 'reconnect_required' : 'unavailable' }
}
