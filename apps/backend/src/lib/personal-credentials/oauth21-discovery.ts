import { AppError } from '@/lib/errors'
import { OutboundBlockedError, pinnedFetch } from '@/lib/net/safe-outbound'

import {
  attemptOutcome,
  discoveryFailure,
  markUnusable,
  urlForLog,
} from './oauth21-discovery-attempts'
import {
  assertSafeAuthorizeUrl,
  assertSafeOAuthUrl,
  fetchOAuthJson,
  OAUTH21_FETCH_TIMEOUT_MS,
  OAuth21UpstreamError,
} from './oauth21-http'

import type { DiscoveryAttempt } from './oauth21-discovery-attempts'
import type { OAuth21Fetch } from './oauth21-http'

export {
  assertSafeAuthorizeUrl,
  assertSafeOAuthUrl,
  fetchOAuthJson,
  OAuth21UpstreamError,
  type OAuth21Fetch,
}

export type OAuth21DiscoveredMetadata = {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint?: string
  clientIdMetadataDocumentSupported?: boolean
  revocationEndpoint?: string
  tokenEndpointAuthMethods?: string[]
  scopesSupported?: string[]
  resource?: string
}

function trimTrailingSlash(value: string): string {
  let end = value.length

  while (end > 0 && value[end - 1] === '/') end -= 1

  return value.slice(0, end)
}

async function tryFetchJson<T>(
  url: string,
  fetchFn: OAuth21Fetch,
  attempts: DiscoveryAttempt[],
): Promise<T | null> {
  try {
    assertSafeOAuthUrl(url, 'OAuth metadata URL')

    const json = await fetchOAuthJson<T>(
      url,
      { method: 'GET', headers: { Accept: 'application/json' } },
      fetchFn,
    )

    attempts.push({ url: urlForLog(url), outcome: 'ok' })

    return json
  } catch (error) {
    if (
      error instanceof AppError &&
      ['outbound_blocked', 'invalid_oauth_url'].includes(error.code)
    ) {
      throw error
    }
    attempts.push({ url: urlForLog(url), outcome: attemptOutcome(error, url) })

    return null
  }
}

function parseResourceMetadataHeader(header: string | null): string | null {
  return header ? (/resource_metadata="([^"]+)"/iu.exec(header)?.[1] ?? null) : null
}

type ProtectedResourceMetadata = {
  resource?: unknown
  authorization_servers?: unknown
  scopes_supported?: unknown
}

function resourceMatchesMcpUrl(resourceRaw: string, mcpUrl: URL): boolean {
  let resource: URL

  try {
    resource = assertSafeOAuthUrl(resourceRaw, 'Protected resource identifier')
  } catch {
    return false
  }
  if (resource.origin !== mcpUrl.origin) return false
  const resPath = trimTrailingSlash(resource.pathname)
  const mcpPath = trimTrailingSlash(mcpUrl.pathname)

  return resPath === '' || mcpPath === resPath || mcpPath.startsWith(`${resPath}/`)
}

function parseProtectedResourceMeta(
  meta: ProtectedResourceMetadata | null,
  mcpUrl: URL,
): { issuer?: string; resource?: string; scopesSupported?: string[] } | null {
  if (!meta || typeof meta !== 'object') return null
  const servers = Array.isArray(meta.authorization_servers)
    ? meta.authorization_servers.filter((item): item is string => typeof item === 'string')
    : []
  const issuer = servers[0]

  if (!issuer) return null
  assertSafeOAuthUrl(issuer, 'Authorization server issuer')
  if (typeof meta.resource === 'string' && !resourceMatchesMcpUrl(meta.resource, mcpUrl)) {
    throw new AppError(
      400,
      'oauth_resource_mismatch',
      'Protected resource metadata does not match this MCP server URL.',
    )
  }

  return {
    issuer,
    resource: typeof meta.resource === 'string' ? meta.resource : undefined,
    scopesSupported: Array.isArray(meta.scopes_supported)
      ? meta.scopes_supported.filter((s): s is string => typeof s === 'string')
      : undefined,
  }
}

async function discoverProtectedResource(
  mcpUrl: URL,
  fetchFn: OAuth21Fetch,
  attempts: DiscoveryAttempt[],
): Promise<{ issuer?: string; resource?: string; scopesSupported?: string[] }> {
  const candidates: string[] = []
  const cleanPath = trimTrailingSlash(mcpUrl.pathname)

  if (cleanPath && cleanPath !== '/') {
    candidates.push(`${mcpUrl.origin}/.well-known/oauth-protected-resource${cleanPath}`)
  }
  candidates.push(`${mcpUrl.origin}/.well-known/oauth-protected-resource`)
  for (const candidate of candidates) {
    const parsed = parseProtectedResourceMeta(
      await tryFetchJson<ProtectedResourceMetadata>(candidate, fetchFn, attempts),
      mcpUrl,
    )

    if (parsed) return parsed
    markUnusable(attempts, 'no authorization_servers')
  }
  try {
    const probe = await fetchFn(mcpUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json, text/event-stream' },
      signal: AbortSignal.timeout(OAUTH21_FETCH_TIMEOUT_MS),
    })

    await probe.body?.cancel().catch(() => {
      /* ignore */
    })
    const headerUrl = parseResourceMetadataHeader(probe.headers.get('www-authenticate'))

    if (headerUrl) {
      const parsed = parseProtectedResourceMeta(
        await tryFetchJson<ProtectedResourceMetadata>(headerUrl, fetchFn, attempts),
        mcpUrl,
      )

      if (parsed) return parsed
      markUnusable(attempts, 'no authorization_servers')
    }
  } catch (error) {
    if (error instanceof OutboundBlockedError) {
      throw new AppError(error.status, 'outbound_blocked', error.message)
    }
  }

  return {}
}

type AuthServerMetadata = {
  issuer?: unknown
  authorization_endpoint?: unknown
  token_endpoint?: unknown
  registration_endpoint?: unknown
  client_id_metadata_document_supported?: unknown
  revocation_endpoint?: unknown
  code_challenge_methods_supported?: unknown
  token_endpoint_auth_methods_supported?: unknown
  scopes_supported?: unknown
}

function authServerMetadataUrls(issuerUrl: URL): string[] {
  const cleanPath = trimTrailingSlash(issuerUrl.pathname)
  const urls: string[] = []

  if (cleanPath && cleanPath !== '/') {
    urls.push(
      `${issuerUrl.origin}/.well-known/oauth-authorization-server${cleanPath}`,
      `${issuerUrl.origin}/.well-known/openid-configuration${cleanPath}`,
    )
  }
  urls.push(
    `${issuerUrl.origin}/.well-known/oauth-authorization-server`,
    `${issuerUrl.origin}/.well-known/openid-configuration`,
  )

  return urls
}

function validateAuthServerMeta(
  raw: AuthServerMetadata | null,
  issuerUrl: URL,
  protectedResource: { resource?: string; scopesSupported?: string[] },
  mcpUrl: URL,
  attempts: DiscoveryAttempt[],
): OAuth21DiscoveredMetadata {
  if (
    !raw ||
    typeof raw.authorization_endpoint !== 'string' ||
    typeof raw.token_endpoint !== 'string'
  ) {
    throw discoveryFailure(mcpUrl, attempts)
  }
  assertSafeAuthorizeUrl(raw.authorization_endpoint)
  assertSafeOAuthUrl(raw.token_endpoint, 'Token endpoint')
  if (typeof raw.registration_endpoint === 'string') {
    assertSafeOAuthUrl(raw.registration_endpoint, 'Registration endpoint')
  }
  if (typeof raw.revocation_endpoint === 'string') {
    assertSafeOAuthUrl(raw.revocation_endpoint, 'Revocation endpoint')
  }
  if (
    typeof raw.issuer === 'string' &&
    trimTrailingSlash(raw.issuer) !== trimTrailingSlash(issuerUrl.toString())
  ) {
    throw new AppError(
      502,
      'oauth_issuer_mismatch',
      'Authorization server metadata issuer does not match the expected issuer URL.',
    )
  }
  if (
    Array.isArray(raw.code_challenge_methods_supported) &&
    !raw.code_challenge_methods_supported.includes('S256')
  ) {
    throw new AppError(400, 'oauth_pkce_unsupported', 'This MCP server does not support PKCE S256.')
  }

  return {
    issuer: typeof raw.issuer === 'string' ? raw.issuer : issuerUrl.origin,
    authorizationEndpoint: raw.authorization_endpoint,
    tokenEndpoint: raw.token_endpoint,
    registrationEndpoint:
      typeof raw.registration_endpoint === 'string' ? raw.registration_endpoint : undefined,
    clientIdMetadataDocumentSupported:
      raw.client_id_metadata_document_supported === true || undefined,
    revocationEndpoint:
      typeof raw.revocation_endpoint === 'string' ? raw.revocation_endpoint : undefined,
    tokenEndpointAuthMethods: Array.isArray(raw.token_endpoint_auth_methods_supported)
      ? raw.token_endpoint_auth_methods_supported.filter((m): m is string => typeof m === 'string')
      : undefined,
    scopesSupported:
      protectedResource.scopesSupported ??
      (Array.isArray(raw.scopes_supported)
        ? raw.scopes_supported.filter((s): s is string => typeof s === 'string')
        : undefined),
    resource: protectedResource.resource,
  }
}

/** Discovers RFC 9728 + RFC 8414 OAuth 2.1 metadata for a remote MCP server URL. */
export async function discoverOAuth21Metadata(
  mcpUrlRaw: string,
  fetchFn: OAuth21Fetch = pinnedFetch,
): Promise<OAuth21DiscoveredMetadata> {
  const mcpUrl = assertSafeOAuthUrl(mcpUrlRaw, 'MCP server URL')
  const attempts: DiscoveryAttempt[] = []
  const protectedResource = await discoverProtectedResource(mcpUrl, fetchFn, attempts)
  const issuerUrl = new URL(protectedResource.issuer ?? mcpUrl.origin)
  let raw: AuthServerMetadata | null = null

  for (const url of authServerMetadataUrls(issuerUrl)) {
    raw = await tryFetchJson<AuthServerMetadata>(url, fetchFn, attempts)
    if (raw?.authorization_endpoint && raw.token_endpoint) break
    markUnusable(attempts, 'missing authorization_endpoint or token_endpoint')
  }

  return validateAuthServerMeta(raw, issuerUrl, protectedResource, mcpUrl, attempts)
}
