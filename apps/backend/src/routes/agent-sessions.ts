import { Hono } from 'hono'

import { agentSubjectId, verifyAgentForActor } from '@/lib/agents/identity'
import { agentSessionClusterContexts, renderAgentKubeconfig } from '@/lib/byos/agent-kubeconfig'
import { listSelectedCredentials } from '@/lib/claude-code-preview/credential-listing'
import {
  CREDENTIALS_MCP_SURFACE,
  credentialsMcpTools,
} from '@/lib/claude-code-preview/credentials-mcp'
import { scopedPathAllowed, verifyPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { nuphosToolsMcp, nuphosToolsSurface } from '@/lib/claude-code-preview/nuphos-tools-mcp'
import { resolvePreviewToolContext } from '@/lib/claude-code-preview/preview-tool-context-resolve'
import {
  dashboardPanelAgent,
  dashboardPanelSessionId,
  verifyDashboardPanelToken,
} from '@/lib/dashboards/panel-principal'
import { AppError, errorHandler, notFoundHandler } from '@/lib/errors'
import { mintPrincipal } from '@/lib/identity/principal'
import { isTokenRevoked } from '@/lib/internal-token/revocation'
import { answerMcp } from '@/lib/mcp/http-answer'
import { createPersonalMcpProxyHandler } from '@/lib/mcp/personal-proxy'
import { calledToolName, fail, handleMcpHttpPayload, usesTools } from '@/lib/mcp/protocol'
import { createTeamMcpProxyHandler } from '@/lib/mcp/proxy'
import { requireAuth, requireTeamMember } from '@/middleware/auth'
import { accountScoped } from '@/routes/agent-sessions/aws'
import { betterStackScoped } from '@/routes/agent-sessions/betterstack'
import {
  cloudflareScoped,
  hetznerScoped,
  linodeScoped,
} from '@/routes/agent-sessions/cloud-accounts'
import { cnCloudScoped } from '@/routes/agent-sessions/cn-clouds'
import { projectScoped } from '@/routes/agent-sessions/gcp'
import { asanaScoped, jiraScoped, linearScoped } from '@/routes/agent-sessions/issue-trackers'
import { requireCloudCredentialRole } from '@/routes/agent-sessions/shared'
import { tailscaleScoped } from '@/routes/agent-sessions/tailscale'
import { sessionScopedConnectors } from '@/routes/agent-sessions/token-connectors'
import { uptimeKumaScoped } from '@/routes/agent-sessions/uptime-kuma'
import { zeaburScoped } from '@/routes/agent-sessions/zeabur'
import { readerDownloads, sessionFileTransfersRouter } from '@/routes/file-transfers'
import { createRouter } from '@/routes/registry/router'
import { conversationTeamApiPathAllowed } from '@/routes/teams/conversation-api-routes'

import type { AgentRef } from '@/lib/agents/identity'
import type { McpSurface, ToolHandler } from '@/lib/mcp/protocol'
import type { AuthVariables, TeamAuthVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'
import type { FileTransferVariables } from '@/routes/file-transfers'
import type { Context, MiddlewareHandler } from 'hono'

/**
 * Agent-side routes — called from inside the sandbox using NUPHOS_TOKEN. The
 * session id in the path identifies which agent is calling; we verify that
 * the authenticated user owns that session before honoring the request.
 */
const router = createRouter('/agent-sessions', new Hono<{ Variables: AgentVars }>())

const bearerOf = (header = '') => (header.startsWith('Bearer ') ? header.slice(7) : undefined)

// Accept normal session tokens or runtime MCP tokens. A runtime bearer must match
// this path's session/team and pass the conversation-capability gates; never fall
// through into general access or expose a general token to configurable runtimes.
const previewMcpOrSessionAuth: MiddlewareHandler<{ Variables: AuthVariables }> = async (
  c,
  next,
) => {
  const bearer = bearerOf(c.req.header('Authorization'))

  if (bearer && verifyDashboardPanelToken(bearer)) return next()
  const claims = bearer ? verifyPreviewMcpToken(bearer) : null

  if (!claims) return requireAuth(c, next)
  if (await isTokenRevoked(claims)) {
    throw new AppError(401, 'token_revoked', 'This conversation token has been revoked')
  }
  if (!scopedPathAllowed(c.req.path, claims)) {
    throw new AppError(403, 'forbidden', 'This token is not valid for this path')
  }
  c.set('userId', claims.sub)
  c.set('principal', mintPrincipal('conversation', claims.sub))
  c.set('previewConversationOwnerUserId', claims.own)
  if (claims.lim) c.set('previewCredentialLimit', claims.lim)
  await next()
}

/** A dashboard panel token vends only the credential routes, read-only. */
const dashboardPanelSessionAuth: MiddlewareHandler<{ Variables: AgentVars }> = async (c, next) => {
  const bearer = bearerOf(c.req.header('Authorization'))
  const claims = bearer ? verifyDashboardPanelToken(bearer) : null

  if (!claims) return next()
  const match = /^(?:\/agent-sessions)?\/([^/]+)\/teams\/([^/]+)(\/.*)$/u.exec(c.req.path)
  const allowed =
    c.req.method === 'GET' &&
    match?.[1] === dashboardPanelSessionId(claims.pid) &&
    match[2] === claims.tid &&
    conversationTeamApiPathAllowed('GET', match[3] ?? '')
  const agent = allowed ? await dashboardPanelAgent(claims) : null

  if (!agent) throw new AppError(403, 'forbidden', 'This token is not valid for this path')
  c.set('userId', claims.sub)
  c.set('principal', mintPrincipal('panel', claims.sub))
  c.set('agent', agent)
  await next()
}

router.use(previewMcpOrSessionAuth)
router.use(dashboardPanelSessionAuth)
router.use('/:sessionId/teams/:teamId/file-transfers/downloads', readerDownloads)

router.use('/:sessionId/*', async (c, next) => {
  const sessionId = c.req.param('sessionId')

  if (!sessionId) throw new AppError(400, 'invalid_request', 'Missing sessionId')
  if ((c.get('agent') as AgentRef | undefined)?.sessionId === sessionId) return next()
  const userId = c.get('userId')
  const conversationOwnerUserId = c.get('previewConversationOwnerUserId') ?? userId
  const ref = await verifyAgentForActor(userId, conversationOwnerUserId, sessionId)

  if (!ref) throw new AppError(403, 'forbidden', 'Session not found or not owned by caller')
  const credentialLimit = c.get('previewCredentialLimit')

  c.set('agent', credentialLimit ? { ...ref, credentialLimit } : ref)
  await next()
})

const teamScoped = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId',
  new Hono<{ Variables: AgentVars & TeamAuthVariables }>(),
)

teamScoped.use(requireTeamMember())
teamScoped.use(requireCloudCredentialRole())

// The Claude Code OpenAB runtime's credentials MCP lists what the
// conversation has selected (live, so mid-conversation changes reflect), then
// fetches each value through the per-provider routes below — same gate, no new
// authorization surface.
teamScoped.handle('agentSessions.teams.selectedCredentials.list', async (c) => {
  const entries = await listSelectedCredentials(c.get('agent'), c.get('teamId'))

  return c.json({ credentials: entries })
})

// The same view as an MCP server (Streamable HTTP, JSON mode) — attached to
// Claude Code preview sessions via ACP `mcpServers`. get_credential dispatches
// back through this router's own vending routes with the caller's bearer, so
// every fetch re-runs the full middleware gate above.
teamScoped.handle('agentSessions.teams.mcp.create', async (c) => {
  const agent = c.get('agent')
  const teamId = c.get('teamId')
  const authorization = c.req.header('Authorization') ?? ''
  const vend = async (credentialPath: string) => {
    const response = await agentSessions.request(
      `/${agent.sessionId}/teams/${teamId}/${credentialPath}`,
      { headers: { Authorization: authorization } },
    )

    return { status: response.status, body: await response.text() }
  }

  return serveMcp(c, async () => ({
    surface: CREDENTIALS_MCP_SURFACE,
    tools: credentialsMcpTools(agent, teamId, vend),
  }))
})

// Nuphos's native tools (memory, dashboards, diagrams, triggers, …) as a second MCP
// server, rendered as cards via the run-frame bridge. Agents await initialize, so it skips the tools.
teamScoped.handle('agentSessions.teams.mcpTools.create', (c) =>
  serveMcp(c, async (payload) => {
    const agent = c.get('agent')
    const ctx = await resolvePreviewToolContext({
      userId: agent.userId,
      conversationOwnerUserId: agent.conversationOwnerUserId,
      teamId: c.get('teamId'),
      sessionId: agent.sessionId,
    })

    return usesTools(payload) ? nuphosToolsMcp(ctx) : { surface: nuphosToolsSurface([]), tools: {} }
  }),
)

async function serveMcp(
  c: Context<{ Variables: AgentVars & TeamAuthVariables }>,
  load: (payload: unknown) => Promise<{ surface: McpSurface; tools: Record<string, ToolHandler> }>,
) {
  let payload: unknown

  try {
    payload = await c.req.json()
  } catch {
    return c.json(fail(null, -32700, 'Parse error'), 400)
  }
  // Every tool is called on the same path, so the access log needs its name.
  c.set('toolName', calledToolName(payload))
  const { surface, tools } = await load(payload)

  return answerMcp(c, handleMcpHttpPayload(payload, tools, surface))
}

// No server->client SSE stream; JSON-response mode only.
const sseUnsupported = (c: Context) =>
  c.json(fail(null, -32000, 'SSE stream not supported; use POST.'), 405)

teamScoped.handle('agentSessions.teams.mcp.list', (c) => sseUnsupported(c))
teamScoped.handle('agentSessions.teams.mcpTools.list', (c) => sseUnsupported(c))

teamScoped.handle('agentSessions.teams.mcpServers.create', createTeamMcpProxyHandler())
teamScoped.handle('agentSessions.teams.mcpServers.get', createTeamMcpProxyHandler())
teamScoped.handle('agentSessions.teams.mcpServers.delete', createTeamMcpProxyHandler())
teamScoped.handle('agentSessions.teams.personalMcp.create', createPersonalMcpProxyHandler())
teamScoped.handle('agentSessions.teams.personalMcp.get', createPersonalMcpProxyHandler())
teamScoped.handle('agentSessions.teams.personalMcp.delete', createPersonalMcpProxyHandler())

// Script-backed native Claude Code skill. The same conversation-scoped bearer
// as the MCP mounts authenticates these REST calls; Plan itself is not an MCP.

teamScoped.include(accountScoped)
teamScoped.include(projectScoped)
teamScoped.include(cloudflareScoped)
teamScoped.include(linodeScoped)
teamScoped.include(hetznerScoped)
teamScoped.include(cnCloudScoped)
teamScoped.include(betterStackScoped)
teamScoped.include(uptimeKumaScoped)
teamScoped.include(linearScoped)
teamScoped.include(jiraScoped)
teamScoped.include(asanaScoped)
teamScoped.include(sessionScopedConnectors)
teamScoped.include(tailscaleScoped)
teamScoped.include(zeaburScoped)

// Vanta and Secureframe are read-only compliance providers: the agent reads
// failing tests through the team-scoped, member-gated `/tests` proxy
// (vanta-integrations.ts / secureframe-integrations.ts). We deliberately do NOT
// expose a raw-credential endpoint to the sandbox for these — the provider
// token/secret stays server-side, matching the prompt contract. Any extra read
// surface (Vanta vulnerabilities, Secureframe controls) should get its own
// scoped proxy rather than handing the raw credential to the agent run.

// File transfer — same handlers as the Desktop team-scoped mount, but tagged
// with the calling session so groups are conversation-scoped.
const fileTransferScoped = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId/file-transfers',
  new Hono<{ Variables: AgentVars & FileTransferVariables }>(),
)

fileTransferScoped.use(async (c, next) => {
  c.set('transferSessionId', c.get('agent').sessionId)
  await next()
})
fileTransferScoped.include(sessionFileTransfersRouter)
teamScoped.include(fileTransferScoped)

router.include(teamScoped)

// Full-session kubeconfig: one context per cluster reachable through this
// session's selected credentials, across every provider. Credentials either
// come from the exec plugin (EKS/GKE) or are long-lived and embedded, so the
// config never expires. Fetched by sync-clusters.sh at sandbox start (and on
// demand). 204 when the session has no team or no reachable clusters, so the
// sync script leaves ~/.kube/config alone.
router.handle('agentSessions.kubeconfig.list', async (c) => {
  const agent = c.get('agent')
  // Membership is re-checked inside (the teamId comes from the stored session
  // row, not a middleware-gated path param, so a user removed from the team
  // must not keep enumerating its cluster inventory through an old session).
  const resolved = await agentSessionClusterContexts(agent.userId, agent.sessionId, {
    fresh: c.req.query('fresh') === '1',
    scope: c.req.query('scope') === 'onprem' ? 'onprem' : 'all',
  })

  if (!resolved || resolved.contexts.length === 0) return c.body(null, 204)

  c.header('Content-Type', 'application/yaml; charset=utf-8')
  c.header('X-Atlas-Agent', agentSubjectId(agent))

  return c.body(renderAgentKubeconfig(resolved.contexts))
})

// Lightweight identity check — handy for sandbox bootstrap scripts.
router.handle('agentSessions.get', (c) => {
  const agent = c.get('agent')

  return c.json({
    sessionId: agent.sessionId,
    userId: agent.userId,
    subjectId: agentSubjectId(agent),
  })
})

export const agentSessions = router.mount()

// This router is also dispatched internally by the ordinary /teams API for a
// conversation principal. Give standalone dispatches the same structured
// errors as the root app instead of Hono's plain-text 500 fallback.
agentSessions.notFound(notFoundHandler)
agentSessions.onError(errorHandler)
