import { createHash, randomBytes } from 'node:crypto'

import { pinnedFetch } from '@/lib/net/safe-outbound'

import {
  assertSafeAuthorizeUrl,
  assertSafeOAuthUrl,
  discoverOAuth21Metadata,
  fetchOAuthJson,
  OAuth21UpstreamError,
} from './oauth21-discovery'

import type { OAuth21DiscoveredMetadata, OAuth21Fetch } from './oauth21-discovery'

export {
  assertSafeAuthorizeUrl,
  assertSafeOAuthUrl,
  discoverOAuth21Metadata,
  OAuth21UpstreamError,
  type OAuth21DiscoveredMetadata,
  type OAuth21Fetch,
}

export type OAuth21TokenAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic'

export type OAuth21Tokens = {
  accessToken: string
  refreshToken: string | null
  expiresAt: Date | null
  scope?: string
}

const MAX_DCR_CACHE = 200
const dcrClientCache = new Map<string, string>()

export function clearCachedOAuth21Client(
  registrationEndpoint?: string,
  redirectUri?: string,
): void {
  if (!registrationEndpoint || !redirectUri) {
    dcrClientCache.clear()

    return
  }
  dcrClientCache.delete(`${registrationEndpoint}\0${redirectUri}`)
}

/** Registers a public PKCE OAuth 2.1 client via RFC 7591 DCR (with bounded in-memory cache). */
export async function registerOAuth21Client(
  registrationEndpoint: string,
  redirectUri: string,
  fetchFn: OAuth21Fetch = pinnedFetch,
): Promise<string> {
  assertSafeOAuthUrl(registrationEndpoint, 'Registration endpoint')
  const cacheKey = `${registrationEndpoint}\0${redirectUri}`
  const cached = dcrClientCache.get(cacheKey)

  if (cached) return cached
  const body = await fetchOAuthJson<{ client_id?: unknown }>(
    registrationEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Nuphos',
        ...(redirectUri.startsWith('https://') ? { client_uri: new URL(redirectUri).origin } : {}),
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    },
    fetchFn,
  )

  if (typeof body.client_id !== 'string' || !body.client_id) {
    throw new OAuth21UpstreamError(502, 'OAuth client registration returned no client_id')
  }
  if (dcrClientCache.size >= MAX_DCR_CACHE) {
    const oldest = dcrClientCache.keys().next().value

    if (oldest !== undefined) dcrClientCache.delete(oldest)
  }
  dcrClientCache.set(cacheKey, body.client_id)

  return body.client_id
}

export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  return { verifier, challenge }
}

export function pickTokenAuthMethod(
  hasClientSecret: boolean,
  supported?: readonly string[],
): OAuth21TokenAuthMethod {
  if (!hasClientSecret) return 'none'
  if (supported?.includes('client_secret_basic') && !supported.includes('client_secret_post')) {
    return 'client_secret_basic'
  }

  return 'client_secret_post'
}

export function buildOAuth21AuthorizeUrl(input: {
  authorizationEndpoint: string
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  scopes?: readonly string[]
  resource?: string
}): string {
  const url = assertSafeAuthorizeUrl(input.authorizationEndpoint)

  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('state', input.state)
  url.searchParams.set('code_challenge', input.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (input.scopes?.length) url.searchParams.set('scope', input.scopes.join(' '))
  if (input.resource) url.searchParams.set('resource', input.resource)

  return url.toString()
}

type TokenEndpointResponse = {
  access_token?: unknown
  refresh_token?: unknown
  expires_in?: unknown
  scope?: unknown
}

function attachClientAuth(
  headers: Record<string, string>,
  params: URLSearchParams,
  input: { clientId: string; clientSecret?: string; authMethod?: OAuth21TokenAuthMethod },
): void {
  const method = input.authMethod ?? (input.clientSecret ? 'client_secret_post' : 'none')

  if (method === 'client_secret_basic' && input.clientSecret) {
    const basic = Buffer.from(`${input.clientId}:${input.clientSecret}`).toString('base64')

    headers.Authorization = `Basic ${basic}`

    return
  }
  params.set('client_id', input.clientId)
  if (method === 'client_secret_post' && input.clientSecret) {
    params.set('client_secret', input.clientSecret)
  }
}

async function postTokenEndpoint(
  input: {
    tokenEndpoint: string
    clientId: string
    clientSecret?: string
    authMethod?: OAuth21TokenAuthMethod
    form: Record<string, string>
    fallbackRefreshToken?: string
  },
  fetchFn: OAuth21Fetch,
): Promise<OAuth21Tokens> {
  assertSafeOAuthUrl(input.tokenEndpoint, 'Token endpoint')
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  }
  const params = new URLSearchParams(input.form)

  attachClientAuth(headers, params, input)
  const body = await fetchOAuthJson<TokenEndpointResponse>(
    input.tokenEndpoint,
    { method: 'POST', headers, body: params.toString() },
    fetchFn,
  )

  if (typeof body.access_token !== 'string' || !body.access_token) {
    throw new OAuth21UpstreamError(502, 'OAuth token response carried no access_token')
  }

  return {
    accessToken: body.access_token,
    refreshToken:
      typeof body.refresh_token === 'string' && body.refresh_token
        ? body.refresh_token
        : (input.fallbackRefreshToken ?? null),
    expiresAt:
      typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) && body.expires_in > 0
        ? new Date(Date.now() + body.expires_in * 1000)
        : null,
    scope: typeof body.scope === 'string' ? body.scope : undefined,
  }
}

export async function exchangeOAuth21Code(
  input: {
    tokenEndpoint: string
    clientId: string
    clientSecret?: string
    authMethod?: OAuth21TokenAuthMethod
    redirectUri: string
    code: string
    codeVerifier: string
    resource?: string
  },
  fetchFn: OAuth21Fetch = pinnedFetch,
): Promise<OAuth21Tokens> {
  return await postTokenEndpoint(
    {
      tokenEndpoint: input.tokenEndpoint,
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      authMethod: input.authMethod,
      form: {
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
        ...(input.resource ? { resource: input.resource } : {}),
      },
    },
    fetchFn,
  )
}

export async function refreshOAuth21Token(
  input: {
    tokenEndpoint: string
    clientId: string
    clientSecret?: string
    authMethod?: OAuth21TokenAuthMethod
    refreshToken: string
    resource?: string
  },
  fetchFn: OAuth21Fetch = pinnedFetch,
): Promise<OAuth21Tokens> {
  return await postTokenEndpoint(
    {
      tokenEndpoint: input.tokenEndpoint,
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      authMethod: input.authMethod,
      fallbackRefreshToken: input.refreshToken,
      form: {
        grant_type: 'refresh_token',
        refresh_token: input.refreshToken,
        ...(input.resource ? { resource: input.resource } : {}),
      },
    },
    fetchFn,
  )
}

/** Best-effort RFC 7009 token revocation. */
export async function revokeOAuth21Token(
  input: {
    revocationEndpoint: string
    clientId: string
    clientSecret?: string
    authMethod?: OAuth21TokenAuthMethod
    token: string
  },
  fetchFn: OAuth21Fetch = pinnedFetch,
): Promise<void> {
  assertSafeOAuthUrl(input.revocationEndpoint, 'Revocation endpoint')
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' }
  const params = new URLSearchParams({ token: input.token })

  attachClientAuth(headers, params, input)
  const response = await fetchFn(input.revocationEndpoint, {
    method: 'POST',
    headers,
    body: params.toString(),
    signal: AbortSignal.timeout(10_000),
  })

  await response.body?.cancel().catch(() => {
    /* ignore */
  })
}
