import { decryptCustomMcpSecret } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { OutboundBlockedError, pinnedFetch } from '@/lib/net/safe-outbound'
import { parseObjectId } from '@/lib/objectid'
import { logEvent } from '@/lib/observability'
import { personalCustomMcpToken } from '@/lib/personal-credentials/custom-mcp-oauth-store'
import { handOut } from '@/lib/personal-credentials/held'
import { agentPrincipals, getAgentCredentialAccess } from '@/routes/agent-sessions/shared'

import { ADMIN_ONLY_CODE, ADMIN_ONLY_REASON, canUseStaticHeaders } from './server-headers'
import { mcpServerAuthType, mcpServerUrlReason, teamMcpServers } from './team-servers'
import { mcpAuthError, mcpRequestHeaders } from './upstream-request'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'
import type { Context } from 'hono'

const PASSTHROUGH_REQUEST_HEADERS = [
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
] as const

const PASSTHROUGH_RESPONSE_HEADERS = ['content-type', 'mcp-session-id', 'cache-control'] as const

const MAX_PROXY_BODY_BYTES = 1024 * 1024 // 1 MiB

function tooLargeError(): AppError {
  return new AppError(413, 'payload_too_large', 'MCP proxy request body exceeds 1 MiB limit.')
}

async function readBoundedBody(req: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get('content-length'))

  if (Number.isFinite(declared) && declared > maxBytes) throw tooLargeError()

  const stream = req.body

  if (!stream) return new Uint8Array(0)

  const reader = (stream as ReadableStream<Uint8Array>).getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  for (;;) {
    const { done, value } = await reader.read()

    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {
        // Ignore stream cancellation error once size limit is exceeded.
      })
      throw tooLargeError()
    }
    chunks.push(value)
  }

  return Buffer.concat(chunks, total)
}

export type McpProxyFetch = typeof pinnedFetch

export type TeamMcpProxyDeps = {
  fetch?: McpProxyFetch
  getAccess?: typeof getAgentCredentialAccess
  resolveOAuthToken?: typeof personalCustomMcpToken
}

/**
 * Proxies one Streamable HTTP MCP request (POST / GET / DELETE) from a runtime
 * session to a team's registered remote MCP server.
 *
 * Every request is authorized against the conversation's live `mcpServerIds`
 * selection. A server with static headers also needs the sender and the
 * conversation owner to be team Admins at that moment.
 * Decrypted headers are attached only on the backend, and the
 * outbound dial uses `pinnedFetch` (DNS-pinned per call, private hosts blocked
 * unless `OUTBOUND_ALLOW_PRIVATE_HOSTS` is set, and redirects refused).
 */
export function createTeamMcpProxyHandler(deps: TeamMcpProxyDeps = {}) {
  const fetchUpstream = deps.fetch ?? pinnedFetch
  const getAccess = deps.getAccess ?? getAgentCredentialAccess
  const resolveOAuthToken = deps.resolveOAuthToken ?? personalCustomMcpToken

  return async (c: Context<{ Variables: AgentVars & TeamAuthVariables }>) => {
    const teamId = c.get('teamId')
    const rawId = c.req.param('serverId') ?? ''
    const serverObjectId = parseObjectId(rawId, 'mcpServerId')
    const access = await getAccess(c.get('agent'), teamId)
    const selected = access.mcpServerIds.some(
      (id) => id.toLowerCase() === serverObjectId.toHexString(),
    )

    if (!selected) {
      throw new AppError(403, 'forbidden', 'MCP server is not selected for this conversation.')
    }

    const server = await teamMcpServers().findOne({ _id: serverObjectId, teamId })

    if (!server) {
      throw new AppError(404, 'mcp_server_not_found', 'MCP server not found.')
    }

    const blocked = mcpServerUrlReason(server.url)

    if (blocked) {
      throw new AppError(400, 'outbound_blocked', blocked)
    }

    const headers = new Headers()

    for (const name of PASSTHROUGH_REQUEST_HEADERS) {
      const value = c.req.header(name)

      if (value) headers.set(name, value)
    }

    if (mcpServerAuthType(server) === 'oauth') {
      const auth = await resolveOAuthToken(
        c.get('agent').userId,
        teamId,
        server._id.toHexString(),
        server.url,
      )

      if (auth.status !== 'connected') {
        if (auth.status === 'not_signed_in') {
          throw new AppError(
            401,
            'mcp_oauth_sign_in_required',
            'Sign in with your own account to use this MCP server.',
          )
        }
        if (auth.status === 'expired') {
          throw new AppError(401, 'mcp_oauth_expired', 'Your sign-in expired. Sign in again.')
        }
        throw new AppError(
          503,
          'mcp_oauth_refresh_unavailable',
          'Could not refresh your sign-in right now. Try again shortly.',
        )
      }
      const { token } = await handOut(c.get('agent').sessionId, auth)

      headers.set('Authorization', `Bearer ${token}`)
    } else {
      if (!(await canUseStaticHeaders(teamId, agentPrincipals(c)))) {
        throw new AppError(
          403,
          ADMIN_ONLY_CODE,
          `${server.name} cannot be used here: ${ADMIN_ONLY_REASON}`,
        )
      }
      try {
        for (const header of server.headers) {
          headers.set(header.name, decryptCustomMcpSecret(header.value))
        }
      } catch {
        throw new AppError(
          502,
          'mcp_headers_unavailable',
          'MCP server headers could not be decrypted. Re-enter them.',
        )
      }
    }

    return forwardMcpHttpRequest(c.req.raw, server.url, headers, fetchUpstream, {
      team_id: teamId,
      mcp_server_id: server._id.toHexString(),
    })
  }
}

/** Copies safe Streamable HTTP MCP headers from the incoming request. */
export function passthroughMcpRequestHeaders(req: Request): Headers {
  const headers = new Headers()

  for (const name of PASSTHROUGH_REQUEST_HEADERS) {
    const value = req.headers.get(name)

    if (value) headers.set(name, value)
  }

  return headers
}

/**
 * Forwards one Streamable HTTP MCP request through `pinnedFetch` with a
 * 1 MiB body limit and redirects refused. Shared by team and personal MCP proxies.
 */
export async function forwardMcpHttpRequest(
  req: Request,
  targetUrl: string,
  headers: Headers,
  fetchUpstream: McpProxyFetch = pinnedFetch,
  logFields: Record<string, string> = {},
): Promise<Response> {
  const method = req.method.toUpperCase()
  const body = method === 'POST' ? await readBoundedBody(req, MAX_PROXY_BODY_BYTES) : undefined
  let upstream: Response

  try {
    upstream = await fetchUpstream(targetUrl, {
      method,
      headers: mcpRequestHeaders(headers),
      body,
      signal: req.signal,
    })
  } catch (err) {
    if (err instanceof OutboundBlockedError) {
      throw new AppError(err.status, 'outbound_blocked', err.message)
    }
    // The runtime's MCP client closed this request (its own timeout or a cancel), which
    // aborted the dial. That is not an upstream fault and nobody reads the answer.
    if (req.signal.aborted) return new Response(null, { status: 499 })
    // The cause is logged (normalizeError), never sent to the client.
    throw new AppError(502, 'mcp_upstream_error', 'Remote MCP server request failed.', undefined, {
      cause: err,
    })
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel().catch(() => undefined)
    throw new AppError(
      502,
      'upstream_redirect_blocked',
      'Remote MCP server returned a redirect, which is not allowed.',
    )
  }

  // A server without a GET stream or session termination answers them 405; that is no rejection.
  if (upstream.status >= 400 && !(upstream.status === 405 && method !== 'POST')) {
    logEvent('warn', 'mcp.upstream.rejected', {
      ...logFields,
      method,
      upstream_status: upstream.status,
      www_authenticate_error: mcpAuthError(upstream.headers.get('www-authenticate')),
    })
  }

  const responseHeaders = new Headers()

  for (const name of PASSTHROUGH_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name)

    if (value) responseHeaders.set(name, value)
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  })
}
