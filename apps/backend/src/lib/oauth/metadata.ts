// OAuth 2.1 discovery metadata for the Nuphos MCP server.
//
// MCP clients (Claude Code, Codex) bootstrap auth by fetching these documents:
//   1. Protected Resource Metadata (RFC 9728) — pointed to by the 401
//      `WWW-Authenticate` challenge on the MCP endpoint; tells the client which
//      authorization server(s) protect this resource.
//   2. Authorization Server Metadata (RFC 8414) — tells the client where to
//      register, authorize, and exchange tokens, and that PKCE (S256) is required.
//
// Pure functions of the public base URL so they can be unit-tested without env.

export const MCP_SCOPE = 'mcp'
export const DECISIONS_SCOPE = 'decisions'
export const SUPPORTED_SCOPES = [MCP_SCOPE, DECISIONS_SCOPE] as const
export type McpScope = (typeof SUPPORTED_SCOPES)[number]

export function parseScopes(scope: string | undefined): string[] {
  return [...new Set((scope ?? '').split(/\s+/u).filter(Boolean))]
}

function supportedScopes(values: readonly string[]): McpScope[] | null {
  if (values.some((value) => !SUPPORTED_SCOPES.includes(value as McpScope))) return null

  return SUPPORTED_SCOPES.filter((value) => values.includes(value))
}

/** Canonical scope string, or null when a scope is unsupported. Empty defaults to mcp. */
export function normalizeScope(scope: string | undefined): string | null {
  const values = parseScopes(scope)
  const normalized = supportedScopes(values.length > 0 ? values : [MCP_SCOPE])

  return normalized ? normalized.join(' ') : null
}

export function scopesOf(scope: string | undefined): McpScope[] | null {
  const values = parseScopes(scope)

  if (values.length === 0) return null

  return supportedScopes(values)
}

export function isDecisionsOnlyScope(scope: string | undefined): boolean {
  const scopes = scopesOf(scope)

  return scopes !== null && scopes.length === 1 && scopes[0] === DECISIONS_SCOPE
}

/** Whether `requested` is within what `granted` allows. `mcp` includes all of `decisions`. */
export function scopeCovers(granted: string | undefined, requested: string | undefined): boolean {
  const allowed = scopesOf(granted)
  const wanted = scopesOf(requested)

  if (!allowed || !wanted) return false

  return wanted.every(
    (scope) =>
      allowed.includes(scope) || (scope === DECISIONS_SCOPE && allowed.includes(MCP_SCOPE)),
  )
}

/**
 * Scopes to register for a client: keep only the supported values, in
 * canonical order, falling back to `mcp` when none remain (or it was not a
 * string). Dynamic client registration ignores values it does not know.
 */
export function registrationScope(scope: unknown): string {
  const values = typeof scope === 'string' ? parseScopes(scope) : []
  const supported = SUPPORTED_SCOPES.filter((value) => values.includes(value))

  return (supported.length ? supported : [MCP_SCOPE]).join(' ')
}

// The canonical resource identifier is the MCP endpoint URL. Access tokens are
// audience-bound to this exact string (RFC 8707).
export function mcpResourceUrl(baseUrl: string): string {
  return `${baseUrl}/mcp`
}

export function buildProtectedResourceMetadata(baseUrl: string): unknown {
  return {
    resource: mcpResourceUrl(baseUrl),
    authorization_servers: [baseUrl],
    scopes_supported: [...SUPPORTED_SCOPES],
    bearer_methods_supported: ['header'],
  }
}

// `authorizeBaseUrl` lets the browser-facing authorize endpoint live on the
// root domain (nuphos.ai proxies /oauth/authorize* to the API, the same way it
// proxies /.well-known for the OIDC issuer) so the consent page shares the
// site's first-party login context and the user sees the brand domain in the
// URL bar. Machine-to-machine endpoints (token, register) stay on the API host.
export function buildAuthorizationServerMetadata(
  baseUrl: string,
  authorizeBaseUrl?: string,
): unknown {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${authorizeBaseUrl || baseUrl}/oauth/authorize`,
    token_endpoint: `${baseUrl}/oauth/token`,
    registration_endpoint: `${baseUrl}/oauth/register`,
    revocation_endpoint: `${baseUrl}/oauth/revoke`,
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...SUPPORTED_SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: [
      'authorization_code',
      'refresh_token',
      'urn:ietf:params:oauth:grant-type:token-exchange',
    ],
    // Public clients (native apps) authenticate with PKCE, not a client secret.
    token_endpoint_auth_methods_supported: ['none'],
    // S256 only — plain PKCE is disallowed by OAuth 2.1.
    code_challenge_methods_supported: ['S256'],
  }
}
