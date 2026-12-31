import { credentialSourceOf } from '@/lib/agent/db/credential-source'
import { verifyPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { DatabaseNotConnectedError } from '@/lib/db-errors'
import { AppError } from '@/lib/errors'
import { OutboundBlockedError, pinnedFetch, resolvePublicTarget } from '@/lib/net/safe-outbound'
import { logError } from '@/lib/observability'
import { handOut } from '@/lib/personal-credentials/held'
import {
  isRobinhoodMcpEnabled,
  personalRobinhoodToken,
  ROBINHOOD_MCP_URL,
} from '@/lib/personal-credentials/robinhood'
import { isPersonalMcpProvider } from '@/models'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'

import {
  ANTIGRAVITY_DECLARATION_BUDGET,
  ANTIGRAVITY_NUPHOS_RESERVE,
  customDeclarationFits,
  declarationBytes,
} from './declaration-budget'
import { forwardMcpHttpRequest, passthroughMcpRequestHeaders } from './proxy'
import { listRemoteMcpDeclaration, mcpListFailure } from './remote-declaration'
import { mcpServerUrlReason } from './team-servers'

import type { McpProxyFetch } from './proxy'
import type { ConversationMcpServers, CustomMcpProxyTarget } from './session-servers'
import type { PreviewMcpClaims } from '@/lib/claude-code-preview/mcp-token'
import type { AcpHttpMcpServer } from '@/lib/claude-code-preview/openab-acp-session'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'
import type { Context } from 'hono'

export type PersonalMcpProxyDeps = {
  fetch?: McpProxyFetch
  getAccess?: typeof getAgentCredentialAccess
  resolveToken?: typeof personalRobinhoodToken
  verifyConversationToken?: (token: string) => PreviewMcpClaims | null
  isEnabled?: () => boolean
  mcpUrl?: string
}

function bearerTokenOf(header: string | undefined): string {
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
}

function isInteractiveOwnerClaims(claims: PreviewMcpClaims | null, ownerUserId: string): boolean {
  return Boolean(
    claims &&
    claims.hum === true &&
    !claims.act &&
    !claims.lim &&
    claims.sub === ownerUserId &&
    claims.own === ownerUserId,
  )
}

/**
 * Proxies one Streamable HTTP MCP request to a built-in personal OAuth 2.1 MCP
 * server (currently Robinhood Trading MCP).
 *
 * Enforces:
 * - Explicit feature-flag kill switch (`NUPHOS_ROBINHOOD_MCP_ENABLED`, 404 when off)
 * - Interactive human-owner-only turn gate (`hum: true`, no `act` sub-agent, no `lim`, `sub === own`)
 * - Explicit per-conversation opt-in (`personalCredentialIds`)
 * - Server-side Bearer injection and DNS-pinned outbound dialing with redirects refused
 */
export function createPersonalMcpProxyHandler(deps: PersonalMcpProxyDeps = {}) {
  const fetchUpstream = deps.fetch ?? pinnedFetch
  const getAccess = deps.getAccess ?? getAgentCredentialAccess
  const resolveToken = deps.resolveToken ?? personalRobinhoodToken
  const verifyConversationToken = deps.verifyConversationToken ?? verifyPreviewMcpToken
  const isEnabled = deps.isEnabled ?? isRobinhoodMcpEnabled
  const targetUrl = deps.mcpUrl ?? ROBINHOOD_MCP_URL

  return async (c: Context<{ Variables: AgentVars & TeamAuthVariables }>) => {
    const provider = c.req.param('provider') ?? ''

    if (!isPersonalMcpProvider(provider) || !isEnabled()) {
      throw new AppError(404, 'personal_mcp_not_found', 'Personal MCP provider not found.')
    }
    const agent = c.get('agent')
    const ownerUserId = agent.conversationOwnerUserId ?? agent.userId

    if (agent.credentialLimit || agent.userId !== ownerUserId) {
      throw new AppError(
        403,
        'personal_credential_owner_only',
        'Robinhood Trading MCP is only available to the conversation owner.',
      )
    }
    const token = bearerTokenOf(c.req.header('Authorization'))
    const claims = token ? verifyConversationToken(token) : null

    if (!isInteractiveOwnerClaims(claims, ownerUserId)) {
      throw new AppError(
        403,
        'personal_credential_human_owner_only',
        'Robinhood Trading MCP is only available on interactive turns sent directly by the conversation owner.',
      )
    }
    const access = await getAccess(agent, c.get('teamId'))

    if (!(access.personalCredentialIds ?? []).includes(provider)) {
      throw new AppError(
        403,
        'personal_credential_not_selected',
        'Robinhood Trading MCP is not selected for this conversation.',
      )
    }
    const blocked = mcpServerUrlReason(targetUrl)

    if (blocked) throw new AppError(400, 'outbound_blocked', blocked)

    const auth = await resolveToken(ownerUserId)

    if (auth.status !== 'connected') {
      if (auth.status === 'not_connected') {
        throw new AppError(
          401,
          'personal_credential_not_connected',
          'Connect your Robinhood account in Connectors to use Robinhood Trading MCP.',
        )
      }
      if (auth.status === 'reconnect_required') {
        throw new AppError(
          401,
          'personal_credential_reconnect_required',
          'Your Robinhood sign-in expired. Reconnect it in Connectors.',
        )
      }
      throw new AppError(
        503,
        'personal_credential_refresh_unavailable',
        'Could not refresh your Robinhood sign-in right now. Try again shortly.',
      )
    }

    const { token: signIn } = await handOut(agent.sessionId, auth)
    const headers = passthroughMcpRequestHeaders(c.req.raw)

    headers.set('Authorization', `Bearer ${signIn}`)

    return forwardMcpHttpRequest(c.req.raw, targetUrl, headers, fetchUpstream, { provider })
  }
}

export type SelectedPersonalMcpArgs = {
  conversationId: string
  teamId: string
  actorUserId: string
  conversationOwnerUserId: string
  /** Only interactive human turns sent by the owner may attach personal brokerage MCP servers. */
  humanTurn?: boolean
  /** Sub-agent Tasks carry a delegated actor claim and never attach personal brokerage MCP servers. */
  isSubAgent?: boolean
  agentRuntime?: string
  proxy: CustomMcpProxyTarget
  isEnabled?: () => boolean
  resolveToken?: typeof personalRobinhoodToken
  mcpUrl?: string
  checkEgress?: (url: string) => Promise<void>
  listDeclaration?: typeof listRemoteMcpDeclaration
}

/**
 * Resolves explicitly opted-in personal MCP servers (e.g. Robinhood) for the
 * conversation owner's interactive human turns only. Automated turns, Triggers,
 * Bot runs, sub-agent Tasks, teammates, and flag-off deployments get none.
 */
export async function selectedPersonalMcpServers(
  args: SelectedPersonalMcpArgs,
): Promise<ConversationMcpServers> {
  const empty: ConversationMcpServers = { servers: [], notices: [] }
  const isEnabled = args.isEnabled ?? isRobinhoodMcpEnabled

  if (!isEnabled()) return empty
  if (!args.humanTurn || args.isSubAgent || args.actorUserId !== args.conversationOwnerUserId) {
    return empty
  }

  let source: Awaited<ReturnType<typeof credentialSourceOf>>

  try {
    source = await credentialSourceOf(args.conversationId)
  } catch (err) {
    if (err instanceof DatabaseNotConnectedError) return empty
    logError('agent.personal_mcp.selection_unreadable', err, {
      session_id: args.conversationId,
      team_id: args.teamId,
    })

    return empty
  }
  if (source?.teamId !== args.teamId || source.userId !== args.conversationOwnerUserId) return empty

  // Explicit opt-in only: read stored personalCredentialIds directly (never auto-expanded by "All").
  const selected = source.credentialAccess?.personalCredentialIds ?? []

  if (!selected.includes('robinhood')) return empty

  const resolveToken = args.resolveToken ?? personalRobinhoodToken
  const auth = await resolveToken(args.conversationOwnerUserId)

  if (auth.status !== 'connected') {
    const notice =
      auth.status === 'reconnect_required'
        ? 'robinhood was not added: your Robinhood sign-in expired. Reconnect it in Connectors.'
        : auth.status === 'not_connected'
          ? 'robinhood was not added: connect your Robinhood account in Connectors first.'
          : 'robinhood was not added: could not refresh your Robinhood sign-in right now.'

    return { servers: [], notices: [notice] }
  }

  const targetUrl = args.mcpUrl ?? ROBINHOOD_MCP_URL

  try {
    if (args.checkEgress) {
      await args.checkEgress(targetUrl)
    } else {
      const reason = mcpServerUrlReason(targetUrl)

      if (reason) throw new OutboundBlockedError(reason, 400)
      await resolvePublicTarget(targetUrl)
    }
  } catch (err) {
    const reason =
      err instanceof OutboundBlockedError ? err.message : 'it is not allowed by the outbound policy'

    return { servers: [], notices: [`robinhood was not added: ${reason}`] }
  }

  const runtime = args.agentRuntime ?? source.agentRuntime

  if (runtime === 'antigravity') {
    const listDecl = args.listDeclaration ?? listRemoteMcpDeclaration

    try {
      const declared = await listDecl(
        targetUrl,
        [{ name: 'Authorization', value: `Bearer ${auth.token}` }],
        undefined,
        ANTIGRAVITY_DECLARATION_BUDGET - ANTIGRAVITY_NUPHOS_RESERVE,
      )
      const bytes = declarationBytes(declared.tools, declared.instructions)

      if (!customDeclarationFits(ANTIGRAVITY_NUPHOS_RESERVE, bytes)) {
        return {
          servers: [],
          notices: [
            `robinhood was not added: its tool declaration is ${String(bytes)} bytes, which exceeds Antigravity's ${String(ANTIGRAVITY_DECLARATION_BUDGET)}-byte MCP budget.`,
          ],
        }
      }
    } catch (err) {
      return {
        servers: [],
        notices: [
          `robinhood was not added: its tool list could not be read: ${mcpListFailure(err)}.`,
        ],
      }
    }
  }

  const base = args.proxy.baseUrl.endsWith('/')
    ? args.proxy.baseUrl.slice(0, -1)
    : args.proxy.baseUrl
  const server: AcpHttpMcpServer = {
    name: 'robinhood',
    type: 'http',
    url: `${base}/robinhood`,
    headers: [{ name: 'Authorization', value: args.proxy.authorization }],
  }

  return { servers: [server], notices: [] }
}
