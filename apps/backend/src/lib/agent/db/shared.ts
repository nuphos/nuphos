import { storedPick } from '@/lib/claude-code-preview/session-config-options'
import { db } from '@/lib/db'
import { tokenTeamFilter } from '@/lib/identity/token-team-scope'

import type { SessionResource } from '../session-resources'
import type { GeneralAccess } from './access'
import type { ArchiveChange } from './archive-log'
import type { ChannelFields } from './channels'
import type { AgentCredentialAccess } from './credential-access'
import type { ConversationTaskState } from '../task-state'
import type { SettingsChange } from './settings-history'
import type { ConversationTimelineEvent } from './timeline-events'
import type { MessageMetadata } from '@/lib/agent/message-metadata'
import type { AgentMessageOrigin, AgentSessionOrigin } from '@/lib/agent/message-origin'
import type { AgentTokenUsageSummary } from '@/lib/agent/token-usage'
import type { RuntimeDefaults } from '@/lib/claude-code-preview/openab-acp-session'
import type { OpenAbProvider } from '@/lib/claude-code-preview/runtime-provider'
import type { SessionConfigOption } from '@/lib/claude-code-preview/session-config-options'
import type { Collection, ObjectId } from 'mongodb'

export type BackgroundWorkLoss = 'session_lost' | 'unreachable'

export type ConversationPreviewAttachment = {
  /** Legacy: set by moves before they stopped minting a session id. Only
   *  getConversationPreviewAttachment reads it, and it answers "no session". */
  forceNew?: boolean
  runtimeDefaults?: RuntimeDefaults
  /** Last model settings this session confirmed; they override runtimeDefaults
   *  on the chip and when the session is recreated (see storedPick). */
  sessionConfig?: SessionConfigOption[]
  openabSessionId: string
  runtimeUrl: string
}

// Legacy forceNew attachments name sessions the runtime never issued.
// Normalize them for every reader; the next prompt replaces the attachment.
export function liveAttachment(
  conversation: Pick<AgentConversation, 'claudeCodePreview'> | null | undefined,
): ConversationPreviewAttachment | null {
  const attachment = conversation?.claudeCodePreview

  return !attachment || attachment.forceNew ? null : attachment
}

/** The model the conversation's next turn runs on, when one was picked. */
export function conversationModel(
  conversation: Pick<AgentConversation, 'claudeCodePreview' | 'initialSessionConfig'>,
): string | undefined {
  const attachment = liveAttachment(conversation)

  return (attachment ? storedPick(attachment) : conversation.initialSessionConfig)?.model
}

// Desktop context MCP calls cannot carry themselves (they only know the conversation id).
export type ConversationPreviewContext = {
  diagramId?: string
  kubeContext?: string
  /** Exact active chat turn; MCP requests use it to durably join tool memory
   * activity back to the turn accumulator across backend replicas. */
  activeTurnKey?: string
  /** Who sent the latest turn; in a shared conversation, not always its owner. Kept after the
   * turn ends: what it left running is still theirs. */
  activeTurnUserId?: string
  /** A cancel for work left by someone who lost the computer was delivered. */
  revokedStopAt?: Date
  /** The turn whose sender lost the computer while it was active; it is not sent to the agent. */
  revokedTurnKey?: string
  /** Origin of that active turn; conversation-principal writes that must come
   * from a live user (e.g. Instructions) require `user`. */
  activeTurnOrigin?: AgentSessionOrigin
  /** Whether that turn's client declared it can run local (Desktop) tools. */
  localTools?: boolean
  secretCard?: boolean
  /** The runtime's guess at the next user prompt; '' while the ended turn awaits one. */
  promptSuggestion?: string
}

export type AgentConversation = ConversationTaskState & {
  _id?: ObjectId
  sessionId: string // Frontend-generated UUID
  userId: string // Nuphos user id
  teamId?: string
  resourceLinkRevision?: number
  linkedResources?: SessionResource[]
  titleManuallySet?: boolean
  title: string
  /** Bot avatar picked by the owner or a manager, e.g. `05-rembrandt`. Absent = derived from sessionId. */
  avatar?: string
  /** The tint a Bot's character sits on, e.g. `sky`. Absent = none. */
  avatarBackground?: string
  /** A Bot any teammate may find and bring into a chat. Absent = private, as Bots made before #5683 are. */
  public?: boolean
  /** Boards the owner pinned to a Bot's details, in the order pinned. Absent = none. */
  pinnedBoardIds?: string[]
  botTemplate?: {
    templateId: string
    version: string
    requirements: { provider: string; required: boolean; reason: string }[]
  }
  /** A Bot's own standing instructions, written by the Bot through `update_self`. */
  instructions?: string
  firstMessage: string
  messageCount: number
  transcriptUpdatedAt?: Date
  /** When the messages were last written; a reaction moves `transcriptUpdatedAt` only. */
  transcriptWrittenAt?: Date
  createdAt: Date
  lastActiveAt: Date
  // Archive marker, set by the owner. Archived conversations stay fully intact and
  // readable; list endpoints only hide them when asked (archived=exclude).
  archivedAt?: Date
  memberArchivedAt?: Record<string, Date> // By user id: someone else archived a shared Task for them alone.
  archiveLog?: ArchiveChange[] // Each archive and restore, oldest first: who, and through what.
  // Teammates beside its owner, by speaking or by invite alike: it lists for them and they may
  // read it; reply follows its computer (access.ts). Older rows also carry unread managerIds.
  participantIds?: string[]
  /** Whether the rest of the team may read; see access.ts. Absent, or an old 'reply', = 'view'. */
  generalAccess?: GeneralAccess | 'reply'
  /** Who joined, left or moved this session, shown between its messages. */
  timelineEvents?: ConversationTimelineEvent[]
  /** Every change of its agent, model, effort or fast mode. Uncapped: never evicted. */
  settingsHistory?: SettingsChange[]
  /** Bumped by each settings write; guards updateConversationSettings. */
  settingsRevision?: number
  /** Incremented at every assistant turn boundary. Absent means zero. */
  activitySeq?: number
  watcherIds?: string[] // Who gets its push notifications; see watch.ts.
  /** The owner's read marker, in `activitySeq` units. Only ever moves forward. */
  readSeq?: number
  compactionSummary?: string
  compactionMessageCount?: number
  parentSessionId?: string // The managing conversation: create_thread's opener or set_thread_parent's choice.
  webhookId?: string // The team webhook this session and its Tasks report to: nuphos_ask's webhook_id.
  // Native Mongo parent reference. Legacy vendor fields stay stored but unused.
  conversationTraceParent?: string
  credentialAccess?: AgentCredentialAccess
  // Keys of the personal accounts it was given (accountKeyOf). Only grows, never sent to clients; absent = not recorded.
  personalHeld?: { v: 1; accounts: string[] }
  // Execution runtime is chosen once when the conversation is created and is
  // changed only by an explicit move. Team settings are defaults for NEW conversations;
  // they must never migrate an existing conversation between agent engines.
  agentRuntime?: OpenAbProvider
  runtimeId?: string
  runtimeLabel?: string
  /** Runtimes this conversation left, so its files there stay readable after a move. */
  previousRuntimeUrls?: string[]
  runtimeOperation?: { token: string; expiresAt: Date }
  runtimeMigration?: {
    fromRuntimeId?: string
    toRuntimeId: string
    movedAt: Date
    movedBy: string
  }
  runtimeFallback?: { failed: string[]; at: Date } // Agents a turn failed on, skipped for an hour
  /** Shadow mode: the agent a reset suggestion named, open until that agent's quota resets. */
  resetSuggestion?: { runtimeId: string; at: Date; until: Date }
  // Claude Code preview attachment: which OpenAB session carries this
  // conversation, on which runtime endpoint. Durable so any backend replica
  // reattaches to the same inner session instead of forking a new one.
  claudeCodePreview?: ConversationPreviewAttachment
  /** Why the turn that forgot the last session failed; cleared when a session opens. */
  forgottenFailure?: string
  /** When every text from before the team's encryption had a checked sealed copy (#7151). */
  olderSealedAt?: Date
  /** Model settings picked before a session exists; the runtime applies them
   *  when it creates one. Cleared by a move, since choices are per agent. */
  initialSessionConfig?: RuntimeDefaults
  /** The project: a folder on this runtime's computer, picked when the task starts and never changed. */
  workspace?: { kind: 'folder'; path: string; runtimeId: string }
  claudeCodePreviewContext?: ConversationPreviewContext
  // What became of whatever the inner agent process left running — background
  // tasks, monitors, watchers. `session_lost` is a resume answering that the
  // inner session is gone; `unreachable` is reattachment giving up without
  // ever getting an answer, which is weaker and worded as such. Kept outside
  // `claudeCodePreview` so a re-attachment write cannot drop it, and durable
  // so the notice survives a backend replica roll. The next prompt consumes it.
  claudeCodePreviewWorkLost?: { at: Date; reason: BackgroundWorkLoss }
  /** sha256 of the standing instructions the attached agent was last given (see `instructionsUpdate`). */
  instructionsDigest?: string
  /** `started` is the legacy one-time introduction, not an active setup lifecycle. */
  botOnboarding?: 'pending' | 'active' | 'completed' | 'started'
  metadata?: {
    locale?: string
    provider?: string
    // Originating channel of the conversation ('app', 'mcp', 'slack.*',
    // 'slack.agent', 'agent.trigger'). Set on creation only.
    source?: string
    client?: AgentClientMeta
  }
  // The memory backend owning its recall, tools and ingest: stamped once at creation, immutable
  // (SPI decision 4 / A3), from resolveForNewSession. Not metadata.provider, the source channel.
  memoryProvider?: string
  // Sticky model fallback, set once when a turn first ends with finishReason 'content-filter':
  // every later turn here runs on toModelId instead of the primary, for the conversation's life.
  modelFallback?: {
    active: boolean
    reason: 'content-filter'
    firstTriggeredAt: Date
    fromModelId: string
    toModelId: string
  }
  tokenUsage?: AgentTokenUsageSummary
} & ChannelFields

// Which external client created the conversation (MCP callers): the OAuth
// client registration name is the strongest signal ("Claude Code", "Codex"),
// with the HTTP User-Agent as the fallback for raw-token callers.
export type AgentClientMeta = {
  name?: string
  oauthClientId?: string
  userAgent?: string
}

export type { AgentCredentialAccess } from './credential-access'

export type AgentMessage = {
  _id?: ObjectId
  sessionId: string
  userId: string
  messageId: string
  index: number
  role: 'user' | 'assistant'
  parts: unknown[]
  /** Runtime-originated assistant turn with no synthetic user message. */
  turnOrigin?: 'autonomous'
  /** A user turn a surface generated for a plan approval, not typed text. */
  turnKind?: 'plan-approval'
  // Where this specific message came in from, for messages that arrived over an
  // external bridge. Absent for messages typed in Nuphos and for every message
  // written before this field existed — additive, so no migration.
  metadata?: MessageMetadata
  origin?: AgentMessageOrigin
  feedback?: AgentMessageFeedback
  /** Emoji reactions, one per emoji and reactor. Never a rating, an approval or a wake. */
  reactions?: AgentMessageReaction[]
  createdAt: Date
  updatedAt: Date
}

// One person's or agent's emoji on a message. Apart from `feedback`: a 👍
// here is not a rating, and the rating is never shown to the agent.
export type AgentMessageReaction = {
  emoji: string
  by: { type: 'user' | 'agent'; id: string; name: string }
  at: Date
}

// Viewer reaction to an assistant message. One feedback per message — a later
// vote (or the optional comment from the thumbs-down dialog) replaces it.
export type AgentMessageFeedback = {
  rating: 'up' | 'down'
  comment?: string
  userId: string
  updatedAt: Date
}

// Persistent agent event trail — first-class data alongside conversations and
// messages (no TTL). One document per event; `event` is a namespaced key
// ('sandbox.created', 'memory.updated', 'credentials.accessed', …) and
// domain-specific payload lives under `data`, so new event families need no
// schema change.
export type AgentEventDoc = {
  _id?: ObjectId
  conversationId: string
  event: string
  ts: Date
  replicaId: string
  userId?: string
  data?: Record<string, unknown>
}

export const agentConversations = (): Collection<AgentConversation> =>
  db().collection<AgentConversation>('agent_conversations')

export const agentMessages = (): Collection<AgentMessage> =>
  db().collection<AgentMessage>('agent_messages')

export const agentEvents = (): Collection<AgentEventDoc> =>
  db().collection<AgentEventDoc>('agent_events')

// Keep legacy user rows reachable, but scope conversation tokens strictly to their own team.
export function withTeamScope(
  base: Record<string, unknown>,
  teamId: string | undefined,
): Record<string, unknown> {
  const tokenTeam = tokenTeamFilter(teamId)

  if (tokenTeam !== undefined) return { ...base, teamId: tokenTeam }
  if (!teamId) return base

  return { ...base, $or: [{ teamId }, { teamId: { $exists: false } }] }
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
