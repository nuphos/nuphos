import type { AcpHttpMcpServer } from './openab-acp-client'
import type { OpenAbPermissionHandler, OpenAbSessionRuntime } from './openab-acp-session'
import type { PreviewTextMetadata, ShownAgentUpdate } from './preview-agent-update'
import type { RuntimeAttachment } from './runtime-attachments'
import type { TeamRuntimeEndpoint } from './team-openab-runtime'
import type { renewTurnCredentials } from './turn-credential-renewal'

/** What one turn of `runClaudeCodePreviewPrompt` runs with. */
export type PromptTurnArgs = {
  teamId: string
  conversationId: string
  userId: string
  /** Durable conversation owner, when it differs from the turn's actor. */
  conversationOwnerUserId?: string
  locale: string
  /** What Nuphos adds to the turn, sent in the blocks before the user's own text. */
  message: string
  /** The user's own words, sent last so a leading slash command reaches the agent. */
  text: string
  attachments?: RuntimeAttachment[]
  endpoint: TeamRuntimeEndpoint
  mcpServers?: AcpHttpMcpServer[]
  /** Nuphos context appended to Claude Code's system prompt (session-scoped). */
  systemPrompt?: string
  /** Session-scoped environment and native skills materialized before discovery. */
  runtime?: OpenAbSessionRuntime
  /** History preamble, resolved lazily when creating a fresh inner session. */
  freshSessionMessage?: (uncertain?: boolean) => string
  signal: AbortSignal
  onTextDelta: (text: string, metadata?: PreviewTextMetadata) => void
  onAgentUpdate?: (update: ShownAgentUpdate) => void
  onPermissionRequest?: OpenAbPermissionHandler
  /** Names this turn in the conversation's stored context. */
  turnKey?: string
  /** See PromptSessionContext. */
  promptId?: string
  /** Mints this turn's runtime env again; the running session gets it every 10 minutes. */
  renewRuntimeEnv?: Parameters<typeof renewTurnCredentials>[0]['mint']
  /** Called just before the prompt goes to the runtime: from then on it may be running. */
  onPromptSend: () => void
}
