const USER_AGENT = 'Nuphos'

/** RFC 6750, 9449 and 9470. Anything else in the header is server text that may echo a token. */
const AUTH_ERRORS = new Set([
  'invalid_request',
  'invalid_token',
  'insufficient_scope',
  'invalid_dpop_proof',
  'use_dpop_nonce',
  'insufficient_user_authentication',
])

/** The headers of a request to an MCP server; a configured `User-Agent` wins. */
export function mcpRequestHeaders(init: Record<string, string> | Headers): Headers {
  const headers = new Headers(init)

  if (!headers.has('user-agent')) headers.set('user-agent', USER_AGENT)

  return headers
}

/** The `error` of an untrusted `WWW-Authenticate` header, only if it is a known code. */
export function mcpAuthError(header: string | null): string | undefined {
  const code = /(?:^|[\s,])error\s*=\s*"?([a-z_]+)(?=["\s,]|$)/.exec(header ?? '')?.[1]

  return code && AUTH_ERRORS.has(code) ? code : undefined
}

/** Why a server refused a request, by its status alone. */
export function statusReason(status: number): string {
  if (status === 405) {
    return (
      'the server answered HTTP 405 to POST, as a legacy HTTP+SSE endpoint does. Only ' +
      'Streamable HTTP is supported: use its Streamable HTTP endpoint (often /mcp) instead'
    )
  }
  if (status >= 300 && status < 400) {
    return `the server redirected (HTTP ${String(status)}), which is not followed`
  }

  return `the server answered HTTP ${String(status)}`
}
