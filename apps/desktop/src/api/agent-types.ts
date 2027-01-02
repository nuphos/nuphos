import type { AgentCredentialAccess } from './agent-credential-types.ts'
import type { AgentInputRequest } from './agent-input-request.ts'
import type { AtWork, ChannelFace } from './channel-face-types.ts'
import type { AgentChannelPost, AgentMessageMention, AgentMessageReply } from './mention-types.ts'
import type { AgentMessageReaction } from './reaction-types.ts'
import type { SessionResource } from './session-resource-types'
import type { AgentProvider } from '../types/runtime.ts'

export type { AgentMessageMention, AgentMessageReply, ChannelMention } from './mention-types.ts'
export type { AgentInputRequest, AgentMessageReaction, ChannelFace }

/** Someone on a conversation: its owner, or a teammate who joined it. */
export type AgentConversationPerson = {
  id: string
  name: string
  email: string
  avatarURL?: string
  /** Former team member (removed, or account deleted) — render dimmed with a "Deactivated" tag. */
  deactivated?: boolean
}

/** Who in the team may open a session without an invite; only a chat offers 'reply'. */
export type GeneralAccess = 'none' | 'view' | 'reply'
/** Who would lose reply if the session moved to a runtime: they cannot use its computer. */
export type ConversationMoveCheck = {
  computer: { deviceId: string; label: string } | null
  losing: { id: string; name: string }[]
  /** The mover owns or manages that computer, so confirming gives them use of it. */
  canGrant: boolean
}

/** A participant replies while they may use the computer the session runs on; else they read. */
export type ConversationAccess = 'owner' | 'reply' | 'view'

/** Whether an agent can reply now, as the server works it out (#3308). */
export type BotPresence =
  | { state: 'online' }
  | { state: 'busy' }
  | {
      state: 'offline'
      reason:
        | 'owner_removed'
        | 'runtime_deleted'
        | 'runtime_disabled'
        | 'computer_offline'
        | 'agent_unavailable'
        | 'sign_in_required'
        | 'usage_limit'
      resetsAt?: string
      /** Why it cannot reply, one sentence in the app's language; absent from an older backend. */
      message?: string
      /** The one fix this viewer can make: only the Bot's owner gets one. */
      action?: 'sign_in' | 'switch_runtime' | 'none'
    }

/** What makes a person an agent: the face it shows, whether this viewer may take it out, and
 *  whether it can reply now. */
export type AgentFace = {
  avatar?: string
  /** The tint a Bot's face sits on, e.g. `sky`. Absent: none. */
  avatarBackground?: string
  provider?: AgentProvider
  removable?: boolean
  presence?: BotPresence
}

export type AgentConversationParticipant = AgentConversationPerson & {
  isOwner: boolean
  role: ConversationAccess | null
  /** Set on a channel's agent, which the Share card lists among its people. */
  agent?: AgentFace
}

/** An agent in a channel: its session, which is the agent. */
export type ChannelAgent = AgentFace &
  AtWork & { sessionId: string; title: string; ownerId: string }

export type AgentConversation = {
  /** Answered questions whose agent has not run the answer yet, with the line their card shows. */
  waitingAnswers?: { requestId: string; note: string }[]
  /** A channel: a place where people and agents talk. It runs no agent of its own. */
  kind?: 'channel'
  external?: 'slack'
  /** Started as a group chat: never a Bot's 1:1 chat, even with one Bot in it. */
  group?: true
  groupPhoto?: string
  faces?: ChannelFace[]
  /** A channel's agents, as their session ids. */
  agentSessionIds?: string[]
  runtimeState?: import('../lib/runtimeExecution').RuntimeExecution
  linkedResources?: SessionResource[]
  sessionId: string
  teamId?: string
  title: string
  /** Picked bot avatar, e.g. `05-rembrandt`. Absent: the one its sessionId selects. */
  avatar?: string
  /** The tint a Bot's face sits on, e.g. `sky`. Absent: none. */
  avatarBackground?: string
  /** A Bot's current standing instructions, in full. */
  instructions?: string
  firstMessage: string
  messageCount: number
  tokenUsage?: AgentTokenUsageSummary
  /** Stable, server-normalized creation origin plus any linked Slack surface. */
  activitySource?: AgentConversationActivitySource
  /** Trigger-run conversations appear only in the trigger's history. */
  triggerRun?: AgentConversationTriggerRun
  isOwner?: boolean
  readOnly?: boolean
  /** The owner: may change the runtime and credentials. */
  canManage?: boolean
  /** May archive it: the owner for everyone, a participant in a Task for themselves alone. */
  canArchive?: boolean
  owner?: AgentConversationPerson
  credentialAccess?: AgentCredentialAccess
  /** A Task under a Bot: the conversation whose credentials and computers it uses. */
  credentialSource?: { sessionId: string }
  transcriptUpdatedAt?: string
  createdAt: string
  lastActiveAt: string
  /** Owner-set archive marker; conversation stays intact and listable. */
  archivedAt?: string
  /** The conversation that opened this one as a thread; the sidebar nests it there. */
  parentSessionId?: string
  workspace?: { kind: 'folder'; path: string; runtimeId: string } // Its project folder
  /** This viewer gets its push notifications. Absent from a backend that predates watching. */
  watching?: boolean
  /** This conversation is backed by a long-lived Claude Code runtime session. */
  claudeCodeRuntimeAttached?: boolean
  agentRuntime?: AgentProvider
  runtimeId?: string
  runtimeLabel?: string
  /** A reply running right now, on any client. */
  activeRun?: { streamId: string; startedAt: string | null } | null
  /** Owner-only: assistant turn boundaries so far, and how many were read on any device. */
  activitySeq?: number
  readSeq?: number
  /** Every open question, oldest first; Desktop resolves each by id after a reply or dismissal. */
  inputRequests?: AgentInputRequest[]
  botOnboarding?: 'pending' | 'active' | 'completed' | 'started'
  /** Someone asked who can sign this conversation's agent in; their message waits for it. */
  signInRequest?: AgentSignInRequest
  /** The newest message, for the row's preview: raw markdown cut short, empty for files only.
   *  `from` names its sender in a group chat, unless it was the viewer; `mine`: the viewer sent it. */
  lastMessage?: { text: string; from?: string; mine?: true }
}

export type AgentSignInRequest = {
  runtimeId: string
  requesterId: string
  requesterName: string
  askedUserIds: string[]
  askedName: string
  askedAt: string
}

export type AgentConversationActivitySource = {
  origin: 'nuphos' | 'slack' | 'trigger' | 'mcp' | 'unknown'
  linkedSlackThread: boolean
}

/** How a trigger fired, recorded per run so a schedule, a provider webhook and
 *  a Run-now press are distinguishable in the Trigger's run list. */
export type AgentTriggerRunKind = 'scheduled' | 'webhook' | 'event' | 'manual'

export type AgentConversationTriggerRun = {
  id: string
  kind?: AgentTriggerRunKind
}

export type AgentTokenUsageSummary = {
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  cachedInputTokens?: number
  /** Cache-WRITE tokens: a subset of inputTokens billed at a premium
   *  (1.25x input). Absent on conversations recorded before cache-write
   *  accounting shipped. */
  cacheWriteTokens?: number
  recordCount: number
  modelCallCount: number
  toolCallCount: number
  providers: AgentTokenUsageProviderTotal[]
  costUsd?: number
  lastRecordedAt?: string
}

export type AgentTokenUsageProviderTotal = {
  provider: string
  modelId: string
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  cachedInputTokens?: number
  cacheWriteTokens?: number
  recordCount: number
  costUsd?: number
}

export type AgentSlackThread = {
  workspaceId: string
  channelId: string
  threadTs: string
  url: string | null
}

export type {
  AgentConversationCredentialsResponse,
  AgentCredentialAccess,
  AgentCredentialOptions,
  AgentCredentialSelection,
} from './agent-credential-types.ts'

export type AgentActiveRun = {
  streamId: string
  startedAt: string | null
}

export type AgentMessageMetadata = {
  version: 1
  sender: {
    type: 'user' | 'agent' | 'system'
    id: string
    displayName: string
    avatarURL?: string
    agentRuntime?: AgentProvider
    /** An agent token's message: the user it acts for. */
    onBehalfOf?: { id: string; displayName: string }
  }
  source: 'nuphos' | 'slack' | 'discord' | 'lark' | 'whatsapp' | 'agent.thread' | 'agent.resource'
  sentAt: string
  /** The session an agent.thread message came from. */
  sourceSessionId?: string
  /** The message this one replies to. */
  replyTo?: AgentMessageReply
  /** A person's answer to question card `requestId`, posted for them; `answeredIn` if in the Inbox. */
  requestId?: string
  answeredIn?: 'inbox'
  answeredCard?: { body?: string; options: string[][] }
  /** A Discord author with no verified Nuphos identity; the name is theirs to choose. */
  unattested?: true
  /** Teammates it @mentions, as the server resolved them. */
  mentions?: AgentMessageMention[]
  /** A channel's wake notice: the newest post it brought. */
  channelPost?: AgentChannelPost
  /** Triggers a Bot was set up with, created paused. */
  createdTriggers?: { id: string; name: string }[]
}

export type AgentPersistedMessage = {
  metadata?: AgentMessageMetadata
  id: string
  role: 'user' | 'assistant'
  parts: unknown[]
  unreadable?: boolean // The text says why it could not be opened here; it is not the message.
  turnOrigin?: 'autonomous'
  turnKind?: 'plan-approval'
  stoppedByUser?: boolean
  /** First persisted at turn start for a user message, or turn end for an assistant message. */
  createdAt?: string
  /** Viewer's stored reaction to this assistant message. */
  feedback?: 'up' | 'down'
  /** Emoji reactions, grouped by emoji in first-seen order. Apart from `feedback`. */
  reactions?: AgentMessageReaction[]
}

export type {
  AgentTimelineEvent,
  AgentTimelinePerson,
  AgentTimelineRuntime,
} from './agent-timeline-types'

export type AgentConversationDetail = AgentConversation & {
  messages: AgentPersistedMessage[]
  /** Absolute transcript index of messages[0]; > 0 when fetched with `tail` and earlier
   *  messages exist (page backwards with agentGetConversationMessages). */
  messagesFirstIndex?: number
  runtimeState?: import('../lib/runtimeExecution').RuntimeExecution
  transcriptUpdatedAt?: string | null
  activeRun?: AgentActiveRun | null
  slackThread?: AgentSlackThread | null
  timelineEvents?: import('./agent-timeline-types').AgentTimelineEvent[]
  /** The runtime's guess at the next prompt, offered in the composer. */
  promptSuggestion?: string | null
  /** A chat the backend asks this Bot's questions in, for its owner: they show here. */
  questionsBotId?: string
}

export type AgentConversationMessagesPage = {
  messages: AgentPersistedMessage[]
  firstIndex: number
}

export type AgentConversationsPage = {
  conversations: AgentConversation[]
  nextCursor: string | null
  hasMore: boolean
}
