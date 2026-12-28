// MCP (Model Context Protocol) server for the Nuphos Agent.
//
// Exposes the Nuphos Agent to external MCP clients — Claude Code, Codex, and any
// other MCP-capable agent — so a developer's coding assistant can talk to the
// Nuphos Agent directly. Both Claude Code and Codex are native MCP clients, so
// an MCP server is the zero-glue integration surface (no custom CLI or A2A
// bridge required on the caller's side).
//
// POST speaks JSON-RPC in JSON-response mode. GET subscribes to a readable
// session's current state over SSE, rebuilt from persisted answers and Task
// reports on reconnect; it does not keep an in-process completion callback.
// A dropped request never cancels the agent's independent run.
//
// The pure JSON-RPC/protocol layer lives in lib/mcp/protocol.ts; the
// agent-touching tool implementations live in routes/mcp/*.

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { authenticateToken } from '@/lib/identity'
import { authenticateCliToken, isCliToken } from '@/lib/identity/cli-tokens'
import { cliTokenKind, mintPrincipal } from '@/lib/identity/principal'
import { runInTokenTeamScope } from '@/lib/identity/token-team-scope'
import { answerMcp } from '@/lib/mcp/http-answer'
import { fail, handleMcpHttpPayload } from '@/lib/mcp/protocol'
import { isConnectionLive } from '@/lib/oauth/connections'
import { mcpResourceUrl } from '@/lib/oauth/metadata'
import { getClient, getGrantUser } from '@/lib/oauth/store'
import { verifyAccessToken } from '@/lib/oauth/tokens'
import { botIsLive } from '@/routes/mcp/bot-scope'
import { subscribeMcpSession } from '@/routes/mcp/notifications'
import { toolsForContext } from '@/routes/mcp/tools'
import { createRouter } from '@/routes/registry/router'

import type { AgentClientMeta } from '@/lib/agent/db'
import type { McpVariables } from '@/routes/mcp/types'
import type { MiddlewareHandler } from 'hono'

// ─── HTTP route ─────────────────────────────────────────────────────────────

// MCP resource-server auth. On a missing/invalid token we emit the RFC 9728
// `WWW-Authenticate` challenge pointing at our Protected Resource Metadata, so
// MCP clients (Claude Code, Codex) can discover the authorization server and
// run the native browser OAuth flow. Accepts either:
//   1. an MCP OAuth access token (issued by /oauth/token via the browser flow), or
//   2. a raw Nuphos session token (the manual `--header` path from #285), or
//   3. a CLI token: a Bot's agent token is held to its team, and its messages are the Bot's.
const requireMcpAuth: MiddlewareHandler<{ Variables: McpVariables }> = async (c, next) => {
  const challenge = `Bearer resource_metadata="${config.auth.publicBaseUrl}/.well-known/oauth-protected-resource"`
  const header = c.req.header('Authorization')

  if (!header?.startsWith('Bearer ')) {
    c.header('WWW-Authenticate', challenge)

    return c.json({ error: 'unauthorized', error_description: 'Authorization required' }, 401)
  }

  const token = header.slice('Bearer '.length)
  const claims = verifyAccessToken(
    token,
    mcpResourceUrl(config.auth.publicBaseUrl),
    config.auth.publicBaseUrl,
  )
  const result = claims
    ? null
    : isCliToken(token)
      ? await authenticateCliToken(token)
      : await authenticateToken(token)
  const grant = claims
    ? {
        userId: claims.sub,
        clientId: claims.client_id,
        grantId: claims.grant,
        issuedAt: new Date(claims.iat * 1000),
      }
    : undefined
  // An OAuth access token ends with its account, as a session does: deleted,
  // or signed out everywhere since its grant was approved. It also ends when the
  // person disconnects the tool.
  const userId = claims
    ? (await getGrantUser(claims.sub, new Date((claims.auth_time ?? claims.iat) * 1000)))?.id
    : result?.user.id
  const cliToken = result && 'cliToken' in result ? result.cliToken : undefined

  if (!userId || !ObjectId.isValid(userId) || (grant && !(await isConnectionLive(grant)))) {
    c.header('WWW-Authenticate', `${challenge}, error="invalid_token"`)

    return c.json({ error: 'invalid_token', error_description: 'Invalid or expired token' }, 401)
  }

  // A Bot's token is that Bot, so it stops with it: archived, no longer a Bot, or its owner gone.
  if (
    cliToken?.botSessionId &&
    !(await botIsLive(cliToken.botSessionId, userId, cliToken.teamId))
  ) {
    return c.json(
      {
        error: 'bot_unavailable',
        error_description: 'This token’s Bot is archived or no longer a Bot.',
      },
      403,
    )
  }

  c.set('userId', userId)
  c.set(
    'principal',
    mintPrincipal(claims ? 'mcp-oauth' : cliToken ? cliTokenKind(cliToken) : 'session', userId),
  )
  c.set('mcpGrant', grant)
  if (cliToken) {
    c.set('cliToken', cliToken)
    c.set('authToken', token)
  }
  if (cliToken?.teamId) return runInTokenTeamScope(cliToken.teamId, next)
  await next()
}

export function createMcpRoutes(quietMs?: number) {
  const router = createRouter('/mcp', new Hono<{ Variables: McpVariables }>())

  router.use(requireMcpAuth)

  router.handle('mcp.create', async (c) => {
    // Attribute the caller: OAuth registration name (Claude Code, Codex, …) is
    // the strongest signal; User-Agent covers the raw-token path.
    const oauthClientId = c.get('mcpGrant')?.clientId
    const oauthClient = oauthClientId ? await getClient(oauthClientId).catch(() => null) : null
    const userAgent = c.req.header('User-Agent')
    const clientMeta: AgentClientMeta = {
      ...(oauthClient?.clientName ? { name: oauthClient.clientName } : {}),
      ...(oauthClientId ? { oauthClientId } : {}),
      ...(userAgent ? { userAgent } : {}),
    }
    const cliToken = c.get('cliToken')
    const tools = toolsForContext({
      userId: c.get('userId'),
      principal: c.get('principal'),
      client: Object.keys(clientMeta).length > 0 ? clientMeta : undefined,
      ...(cliToken ? { cliToken: { principal: cliToken, token: c.get('authToken') } } : {}),
    })

    let payload: unknown

    try {
      payload = await c.req.json()
    } catch {
      return c.json(fail(null, -32700, 'Parse error'), 400)
    }

    return answerMcp(c, handleMcpHttpPayload(payload, tools), quietMs)
  })

  router.handle('mcp.list', subscribeMcpSession)

  return router.mount()
}

export const mcp = createMcpRoutes()
