import { ObjectId } from 'mongodb'

import { credentialSourceOf } from '@/lib/agent/db/credential-source'
import { DatabaseNotConnectedError } from '@/lib/db-errors'
import { OutboundBlockedError, resolvePublicTarget } from '@/lib/net/safe-outbound'
import { logError, logEvent } from '@/lib/observability'
import { personalCustomMcpToken } from '@/lib/personal-credentials/custom-mcp-oauth-store'
import { withAllExpanded } from '@/routes/agent/credential-access'

import { canUseStaticHeaders, resolveServerHeaders } from './server-headers'
import { mcpServerUrlReason, reservedMcpServerName, teamMcpServers } from './team-servers'

import type { ResolveCustomMcpOAuthToken } from './server-headers'
import type { TeamMcpServer } from './team-servers'
import type { AcpHttpMcpServer } from '@/lib/claude-code-preview/openab-acp-session'

export type ConversationMcpServers = {
  servers: AcpHttpMcpServer[]
  notices: string[]
}

export type PreviewSessionAccess = {
  mcpServers: AcpHttpMcpServer[]
  notices: string[]
  runtimeEnv?: Record<string, string>
}

export type CustomMcpProxyTarget = {
  /** Backend mount prefix ending in `/mcp-servers` (e.g. `${mount}/mcp-servers`). */
  baseUrl: string
  /** Conversation-scoped Authorization header value (`Bearer <token>`). */
  authorization: string
}

export type AssembleMcpServersArgs = {
  selectedIds: readonly string[]
  servers: readonly TeamMcpServer[]
  /**
   * When set, hand the runtime a backend proxy URL and the conversation bearer
   * instead of the upstream URL and decrypted secrets. Every proxied request
   * is then authorized live and dialed via `pinnedFetch` on the backend.
   */
  proxy?: CustomMcpProxyTarget
  resolveOAuthToken?: ResolveCustomMcpOAuthToken
  /** False leaves out servers with static headers, with a notice. */
  staticHeadersAllowed: boolean
  /** Classifies the host the way a dial would. Defaults to `resolvePublicTarget`. */
  checkEgress?: (url: string) => Promise<void>
  log?: (fields: Record<string, unknown>) => void
}

const HEX_ID = /^[a-f0-9]{24}$/i

const LOAD_NOTICE =
  'Custom MCP servers were not added: their selection could not be read for this turn.'

/**
 * What may be logged or stored. Header values are not part of it: they exist only on the
 * in-memory ACP config the runtime is handed.
 */
export function customMcpLogFields(
  servers: readonly AcpHttpMcpServer[],
  notices: readonly string[],
): {
  servers: { name: string; url: string; headers: string[] }[]
  notices: string[]
} {
  return {
    servers: servers.map((server) => ({
      name: server.name,
      url: server.url,
      headers: server.headers.map((header) => header.name),
    })),
    notices: [...notices],
  }
}

function objectIds(ids: readonly string[]): ObjectId[] {
  return ids.filter((id) => HEX_ID.test(id)).map((id) => new ObjectId(id))
}

async function defaultEgress(url: string): Promise<void> {
  const reason = mcpServerUrlReason(url)

  if (reason) throw new OutboundBlockedError(reason, 400)
  await resolvePublicTarget(url)
}

function egressNotice(name: string, err: unknown): string {
  const reason =
    err instanceof OutboundBlockedError ? err.message : 'it is not allowed by the outbound policy'

  return `${name} was not added: ${reason}`
}

/**
 * Selected servers as ACP HTTP entries, in selection order.
 *
 * `OUTBOUND_*` applies at handoff (`resolvePublicTarget` refuses a blocked or private
 * host unless `OUTBOUND_ALLOW_PRIVATE_HOSTS` is set, omitting the server with a notice).
 * When `proxy` is set (always in `previewSessionAccess`), the runtime receives a backend
 * proxy URL and the conversation bearer rather than the upstream URL and decrypted
 * headers; the backend injects the decrypted headers and dials the upstream via
 * `pinnedFetch` on every call (DNS-pinned, redirects blocked).
 */
export async function assembleConversationMcpServers(
  args: AssembleMcpServersArgs,
): Promise<ConversationMcpServers> {
  const checkEgress = args.checkEgress ?? defaultEgress
  const byId = new Map(args.servers.map((server) => [server._id.toHexString(), server]))
  const notices: string[] = []
  const servers: AcpHttpMcpServer[] = []

  for (const id of args.selectedIds) {
    const server = byId.get(id.toLowerCase())

    if (!server) {
      notices.push(`MCP server ${id} is selected but is not registered for this team.`)
      continue
    }
    // Stored before the name was reserved; it could pass for a Nuphos server.
    if (reservedMcpServerName(server.name)) {
      notices.push(`${server.name} was not added: its name is reserved for Nuphos. Rename it.`)
      continue
    }
    const resolved = await resolveServerHeaders(
      server,
      args.staticHeadersAllowed,
      args.resolveOAuthToken,
    )

    if ('notice' in resolved) {
      notices.push(resolved.notice)
      continue
    }
    const { headers } = resolved

    try {
      await checkEgress(server.url)
    } catch (err) {
      notices.push(egressNotice(server.name, err))
      continue
    }
    if (args.proxy) {
      const base = args.proxy.baseUrl.endsWith('/')
        ? args.proxy.baseUrl.slice(0, -1)
        : args.proxy.baseUrl

      servers.push({
        name: server.name,
        type: 'http',
        url: `${base}/${server._id.toHexString()}`,
        headers: [{ name: 'Authorization', value: args.proxy.authorization }],
      })
    } else {
      servers.push({ name: server.name, type: 'http', url: server.url, headers })
    }
  }
  args.log?.(customMcpLogFields(servers, notices))

  return { servers, notices }
}

/**
 * Selected team MCP servers for one conversation. A task under a Bot uses the Bot's
 * selection, the same way its other connectors do. Unselected servers are not loaded.
 */
export async function selectedConversationMcpServers(args: {
  conversationId: string
  teamId: string
  /** Active turn actor; personal OAuth MCP grants are resolved only for this user. */
  actorUserId: string
  proxy?: CustomMcpProxyTarget
}): Promise<ConversationMcpServers> {
  const empty: ConversationMcpServers = { servers: [], notices: [] }
  let source: Awaited<ReturnType<typeof credentialSourceOf>>

  try {
    source = await credentialSourceOf(args.conversationId)
  } catch (err) {
    if (err instanceof DatabaseNotConnectedError) return empty
    logError('agent.mcp.selection_unreadable', err, {
      session_id: args.conversationId,
      team_id: args.teamId,
    })

    return { servers: [], notices: [LOAD_NOTICE] }
  }
  if (source?.teamId !== args.teamId) return empty
  const access = await withAllExpanded(source.credentialAccess, args.teamId, source.userId)
  const selectedIds = access?.mcpServerIds ?? []

  if (selectedIds.length === 0) return empty
  const ids = objectIds(selectedIds)
  const found =
    ids.length === 0
      ? []
      : await teamMcpServers()
          .find({ teamId: args.teamId, _id: { $in: ids } })
          .toArray()
  const built = await assembleConversationMcpServers({
    selectedIds,
    servers: found,
    proxy: args.proxy,
    staticHeadersAllowed: await canUseStaticHeaders(args.teamId, [args.actorUserId, source.userId]),
    resolveOAuthToken: (server) =>
      personalCustomMcpToken(args.actorUserId, args.teamId, server._id.toHexString(), server.url),
  })

  logEvent('info', 'agent.mcp.custom_servers', {
    session_id: args.conversationId,
    team_id: args.teamId,
    ...customMcpLogFields(built.servers, built.notices),
  })

  return built
}

/** The notice block appended to a turn's system prompt. Empty when nothing was skipped. */
export function appendMcpServerNotices(
  prompt: string | undefined,
  notices: readonly string[],
): string | undefined {
  if (notices.length === 0) return prompt
  const block = ['## Custom MCP servers', '', ...notices.map((notice) => `- ${notice}`)].join('\n')

  return prompt ? `${prompt}\n\n${block}` : block
}
