// The Claude Code runtime's credentials MCP surface: list what the
// conversation has selected, then fetch one value. The value fetch is injected
// as `vend` (an internal dispatch to the existing per-provider vending routes)
// so this module carries no authorization logic of its own — the routes' gate
// is the gate.
import { waitPastSessionCutoffs } from '@/lib/internal-token/revocation'
import { toolError, toolResult } from '@/lib/mcp/protocol'
import { selectedConversationMcpServers } from '@/lib/mcp/session-servers'
import type { PreviewSessionAccess } from '@/lib/mcp/session-servers'

import { listSelectedCredentials, listSessionCredentials } from './credential-listing'
import { mintPreviewMcpToken } from './mcp-token'
import { runtimeBackendUrl } from './runtime-backend-url'
import { hiddenSkills } from './hidden-skills'
import { skillSyncEnv } from './runtime-skills-token'

import type { AcpHttpMcpServer } from './openab-acp-client'
import type { AgentRef } from '@/lib/agents/identity'
import type { McpSurface, ToolHandler } from '@/lib/mcp/protocol'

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

// A teammate's own turn runs in their HOME. Everything else, including
// automated turns, acts as the session owner and runs in the owner's.
export function previewSessionActor(
  userId: string,
  conversationOwnerUserId: string,
  humanTurn?: boolean,
): string | undefined {
  return humanTurn && userId !== conversationOwnerUserId ? userId : undefined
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

  if (!base || !userId) return { mcpServers: [], notices: [] }
  const mount = `${base.endsWith('/') ? base.slice(0, -1) : base}/agent-sessions/${conversationId}/teams/${teamId}`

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
  const custom =
    options?.includeCustomMcp === false
      ? { servers: [], notices: [] }
      : await selectedConversationMcpServers({
          conversationId,
          teamId,
          agentRuntime: options?.agentRuntime,
          proxy: {
            baseUrl: `${mount}/mcp-servers`,
            authorization: `Bearer ${token}`,
          },
        })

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
    ],
    notices: custom.notices,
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
        sessionActor: previewSessionActor(userId, conversationOwnerUserId, options?.humanTurn),
        sessionHomeEpoch: options?.sessionHomeEpoch,
      }),
      // Every session compacts at 200k, not the model's full window (the ~57k fixed prompt
      // needs the headroom, #3970, #4195); a Bot skips the next-prompt suggestion nobody sees.
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000',
      ...(options?.bot ? { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '0' } : {}),
    },
  }
}

// Same contract as Claude Code's Bash tool: a one-line intent the chat UI
// shows as the tool card title. claude-agent-acp titles MCP calls by bare
// tool name, so this is the only way a credential call reads as a sentence.
const DESCRIPTION_PROPERTY = {
  type: 'string',
  description:
    'Clear, concise description of what this call is for, in 5-10 words, in ' +
    "the user's language. Shown to the user as the step title.",
}

export const CREDENTIALS_MCP_SURFACE: McpSurface = {
  serverName: 'nuphos-credentials',
  instructions:
    'Cloud credentials the user selected for this Nuphos conversation. Call ' +
    'list_credentials to see what is available, then get_credential with a ' +
    '(provider, id) pair from that list. Values are short-lived; fetch them ' +
    'right before use instead of storing them. Credential selection is per ' +
    'conversation: one bound to the team but not ticked here is listed under ' +
    '`notSelected` and cannot be fetched until the user ticks it.',
  toolDefinitions: [
    {
      name: 'list_credentials',
      description:
        'List the credentials selected for this conversation. Returns one entry ' +
        'per credential with its provider (aws, gcp, linode, hetzner, github, ' +
        'device, …), id, and a human-readable label. Entries with a `usage` ' +
        'note have no value for get_credential; follow the note instead. ' +
        '`notSelected` lists credentials the user may use that are bound to ' +
        'the team but not enabled for this conversation (`selected: false`); ' +
        'get_credential refuses them. When the task needs one, follow its ' +
        '`hint` to ask for it instead of saying no credential exists. The ' +
        'selection is live — the user can change it mid-conversation. GitHub/Linear entries ' +
        'include identityPreference: the selected personal login or team identity. Confirm ' +
        'the effective actor with the provider setup script, since the handout may fall back ' +
        'to the team. A personal identity on a selected team binding does not grant standalone ' +
        'personal token access. An unselected personal row refers only to standalone token ' +
        'access, not to the acting identity on a selected team binding.',
      inputSchema: { type: 'object', properties: { description: DESCRIPTION_PROPERTY } },
    },
    {
      name: 'get_credential',
      description:
        'Fetch the value of one selected credential — e.g. short-lived AWS STS ' +
        'keys or a GCP access token. Use the provider and id exactly as returned ' +
        'by list_credentials.',
      inputSchema: {
        type: 'object',
        properties: {
          provider: { type: 'string', description: 'Provider key from list_credentials.' },
          id: { type: 'string', description: 'Credential id from list_credentials.' },
          description: DESCRIPTION_PROPERTY,
        },
        required: ['provider', 'id'],
      },
    },
  ],
}

/** Dispatches a vending-route suffix under the session's team mount. */
export type CredentialVend = (credentialPath: string) => Promise<{ status: number; body: string }>

export function credentialsMcpTools(
  agent: AgentRef,
  teamId: string,
  vend: CredentialVend,
): Record<string, ToolHandler> {
  return {
    list_credentials: async () => {
      const { selected, unselected } = await listSessionCredentials(agent, teamId)

      return toolResult({
        credentials: selected.map(({ credentialPath: _path, ...entry }) => entry),
        ...(unselected.length > 0 ? { notSelected: unselected } : {}),
      })
    },
    get_credential: async (args) => {
      const provider = typeof args.provider === 'string' ? args.provider : ''
      const id = typeof args.id === 'string' ? args.id : ''

      if (!provider || !id) return toolError('`provider` and `id` are required.')
      // Re-list on every fetch so a mid-conversation deselection revokes access
      // immediately, and so the vending path can never be caller-constructed.
      const entries = await listSelectedCredentials(agent, teamId)
      const entry = entries.find((item) => item.provider === provider && item.id === id)

      if (!entry) {
        return toolError(
          `No selected credential matches provider=${provider} id=${id}. ` +
            'Call list_credentials for the current selection; one listed under ' +
            '`notSelected` must be ticked by the user first.',
        )
      }

      if (!entry.credentialPath) {
        return toolError(`${provider} ${id} has no value to fetch. ${entry.usage ?? ''}`.trim())
      }

      const { status, body } = await vend(entry.credentialPath)

      if (status < 200 || status >= 300) {
        return toolError(`Credential fetch failed (${String(status)}): ${body}`)
      }

      let value: unknown = body

      try {
        value = JSON.parse(body)
      } catch {
        // Non-JSON vend responses are passed through as text.
      }

      return toolResult({ provider, id, label: entry.label, credential: value })
    },
  }
}
