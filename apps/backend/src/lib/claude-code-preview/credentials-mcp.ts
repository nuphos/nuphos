// The Claude Code runtime's credentials MCP surface: list what the
// conversation has selected, then fetch one value. The value fetch is injected
// as `vend` (an internal dispatch to the existing per-provider vending routes)
// so this module carries no authorization logic of its own — the routes' gate
// is the gate.
import { waitPastSessionCutoffs } from '@/lib/internal-token/revocation'
import { selectedPersonalMcpServers } from '@/lib/mcp/personal-proxy'
import { selectedConversationMcpServers } from '@/lib/mcp/session-servers'
import { logEvent } from '@/lib/observability'
import { noteUsableAccounts } from '@/lib/personal-credentials/held'
import type { PreviewSessionAccess } from '@/lib/mcp/session-servers'

import { listSelectedCredentials } from './credential-listing'
import { hiddenSkills } from './hidden-skills'
import { mintPreviewMcpToken } from './mcp-token'
import { runtimeBackendUrl } from './runtime-backend-url'
import { skillSyncEnv } from './runtime-skills-token'

export {
  CREDENTIALS_MCP_SURFACE,
  credentialsMcpTools,
  type CredentialVend,
} from './credentials-mcp-surface'

/**
 * The MCP servers attached to one conversation's Claude Code session: the
 * credentials surface and Nuphos's native tools, both on this backend. The
 * bearer is a short-lived token scoped to exactly this (session, team) mount —
 * never the user's general token, because the runtime endpoint it travels to
 * is team-admin-configurable. Empty when no sandbox-reachable base URL is
 * configured.
 */
// A runtime in this cluster reaches the backend Service directly — the public
// URL sits behind Cloudflare, whose 100s proxy timeout kills chunked decision
// waits and adds a pointless egress round-trip. A runtime elsewhere cannot
// resolve that name at all, so it is handed the public base instead.
export function previewMcpBaseUrl(external?: boolean, backendUrl?: string): string | undefined {
  return backendUrl ?? runtimeBackendUrl(external)
}

// Every turn on such a runtime would hit this, so say it once per process.
let warnedNoPublicBackendUrl = false

export function resetNoPublicBackendUrlWarningForTest(): void {
  warnedNoPublicBackendUrl = false
}

function warnNoPublicBackendUrl(): void {
  if (warnedNoPublicBackendUrl) return
  warnedNoPublicBackendUrl = true
  logEvent('warn', 'agent.mcp.public_backend_url_missing', {
    message:
      'A session on an external runtime gets no Nuphos MCP servers (nuphos-tools, ' +
      'nuphos-credentials) because this backend has no URL that runtime can reach. ' +
      'Set NUPHOS_PUBLIC_BACKEND_URL to an https URL, or http on localhost for local development.',
  })
}

export function previewSessionEnv(args: {
  base: string
  token: string
  conversationId: string
  teamId: string
  /** Whose personal skills this turn may load, if anyone's. */
  personalSkillsOf?: string
  /** Names a HOME other than the owner's: a teammate's own, or the automated turns' one. */
  sessionActor?: string
  sessionHomeEpoch?: number
}): Record<string, string> {
  return {
    ...skillSyncEnv(args.teamId, args.personalSkillsOf, args.base),
    // Native skills share the classic setup scripts. Give those scripts the
    // same variable names they already understand, but with the narrowly
    // scoped preview bearer rather than a user's general Nuphos token.
    NUPHOS_TOKEN: args.token,
    NUPHOS_BACKEND_URL: args.base,
    NUPHOS_SESSION_ID: args.conversationId,
    NUPHOS_SESSION_HOME_EPOCH: String(args.sessionHomeEpoch ?? 0),
    ...(args.sessionActor ? { NUPHOS_SESSION_ACTOR: args.sessionActor } : {}),
    // Skills address team-scoped routes as /teams/$TEAM/...
    TEAM: args.teamId,
    NUPHOS_TEAM_ID: args.teamId,
  }
}

// CLIs rank credentials in the environment above the files a connector's setup
// script writes, so ones the runtime already carries (an instabox Vault item, a
// shell export) would beat the connector the conversation selected. Clear them
// for the selected providers only: without a connector, the runtime's own stay.
// Empty reads as unset; an empty AWS_PROFILE does not, so it names the profile
// the aws skill writes.
const CONNECTOR_ENV: Record<string, Record<string, string>> = {
  aws: {
    AWS_ACCESS_KEY_ID: '',
    AWS_SECRET_ACCESS_KEY: '',
    AWS_SESSION_TOKEN: '',
    AWS_PROFILE: 'default',
  },
  github: { GH_TOKEN: '', GITHUB_TOKEN: '' },
}

function connectorEnv(providers: string[]): Record<string, string> {
  return Object.fromEntries(
    providers.flatMap((provider) => Object.entries(CONNECTOR_ENV[provider] ?? {})),
  )
}

// A turn acting for a teammate runs in their HOME, whether it is their own
// message or not. Only a turn acting as the session owner runs in the owner's.
export function previewSessionActor(
  userId: string,
  conversationOwnerUserId: string,
): string | undefined {
  return userId !== conversationOwnerUserId ? userId : undefined
}

export type PreviewSessionAccessOptions = {
  external?: boolean
  backendUrl?: string
  /** The actor sent this turn's message; otherwise the turn acts as the session owner. */
  humanTurn?: boolean
  /** From `nuphosToolsVersion`; a change makes the runtime respawn an idle agent. */
  toolsVersion?: string
  /** Set for a sub-agent thread: its tokens name the parent as the RFC 8693 actor. */
  parentSessionId?: string
  sessionHomeEpoch?: number
  /** A Bot's own session, which it resumes for weeks. */
  bot?: boolean
  agentRuntime?: string // Antigravity is held to the tool-declaration budget
  includeCustomMcp?: boolean
}

export async function previewSessionAccess(
  conversationId: string,
  teamId: string,
  userId: string,
  conversationOwnerUserId = userId,
  options?: PreviewSessionAccessOptions,
): Promise<PreviewSessionAccess> {
  const base = previewMcpBaseUrl(options?.external, options?.backendUrl)

  if (!base && options?.external) warnNoPublicBackendUrl()
  if (!base || !userId) return { mcpServers: [], notices: [] }
  const mount = `${base.endsWith('/') ? base.slice(0, -1) : base}/agent-sessions/${conversationId}/teams/${teamId}`

  await noteUsableAccounts({
    sessionId: conversationId,
    teamId,
    actorUserId: userId,
    ownerUserId: conversationOwnerUserId,
    humanTurn: options?.humanTurn,
  })
  // Cutoffs only move up, so a token minted in the second the session was
  // archived would stay revoked: mint past it. Best effort, it only costs a turn.
  await waitPastSessionCutoffs([conversationId]).catch(() => undefined)
  const token = await mintPreviewMcpToken({
    userId,
    conversationOwnerUserId,
    sessionId: conversationId,
    teamId,
    apiOrigin: base,
    humanTurn: options?.humanTurn,
    ...(options?.parentSessionId ? { actor: `session:${options.parentSessionId}` } : {}),
  })
  const headers = [{ name: 'Authorization', value: `Bearer ${token}` }]
  const selected = await listSelectedCredentials(
    {
      userId,
      sessionId: conversationId,
      ...(conversationOwnerUserId !== userId ? { conversationOwnerUserId } : {}),
    },
    teamId,
  ).catch(() => [])
  const [custom, personalMcp] =
    options?.includeCustomMcp === false
      ? [
          { servers: [], notices: [] },
          { servers: [], notices: [] },
        ]
      : await Promise.all([
          selectedConversationMcpServers({
            conversationId,
            teamId,
            actorUserId: userId,
            agentRuntime: options?.agentRuntime,
            proxy: {
              baseUrl: `${mount}/mcp-servers`,
              authorization: `Bearer ${token}`,
            },
          }),
          selectedPersonalMcpServers({
            conversationId,
            teamId,
            actorUserId: userId,
            conversationOwnerUserId,
            humanTurn: options?.humanTurn,
            isSubAgent: Boolean(options?.parentSessionId),
            agentRuntime: options?.agentRuntime,
            proxy: {
              baseUrl: `${mount}/personal-mcp`,
              authorization: `Bearer ${token}`,
            },
          }),
        ])

  return {
    mcpServers: [
      { name: 'nuphos-credentials', type: 'http', url: `${mount}/mcp`, headers },
      {
        name: 'nuphos-tools',
        type: 'http',
        url: options?.toolsVersion
          ? `${mount}/mcp-tools?tools=${options.toolsVersion}`
          : `${mount}/mcp-tools`,
        headers,
      },
      ...custom.servers,
      ...personalMcp.servers,
    ],
    notices: [...custom.notices, ...personalMcp.notices],
    runtimeEnv: {
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', // Nuphos memory replaces Claude Code's own
      ...connectorEnv(selected.map((entry) => entry.provider)),
      NUPHOS_HIDDEN_SKILLS: hiddenSkills(selected).join(','),
      ...previewSessionEnv({
        base,
        token,
        conversationId,
        teamId,
        // Personal skills come only on the owner's own turns: a guest's turn gets none, so
        // nobody's skills are written into a conversation home that belongs to someone else.
        personalSkillsOf: userId === conversationOwnerUserId ? userId : undefined,
        sessionActor: previewSessionActor(userId, conversationOwnerUserId),
        sessionHomeEpoch: options?.sessionHomeEpoch,
      }),
      // Every session compacts at 200k, not the model's full window (the ~57k fixed prompt
      // needs the headroom, #3970, #4195); a Bot skips the next-prompt suggestion nobody sees.
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000',
      ...(options?.bot ? { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0' } : {}),
    },
  }
}
