import type { ConversationTriggerRun } from '@/lib/agent/conversation-trigger-run'
import type { AgentClientMeta, AgentConversation, AgentCredentialAccess } from '@/lib/agent/db'
import type { LostPrompt } from '@/lib/agent/lost-turn'
import type { AgentSessionOrigin } from '@/lib/agent/message-origin'
import type { PendingUserMessage, QueuedChatTurn } from '@/lib/agent/pending-message-types'
import type { LarkReplyToolContext, SlackReplyToolContext } from '@/lib/agent/tools-skilled/types'
import type { RuntimeDefaults } from '@/lib/claude-code-preview/openab-acp-session'
import type { UIMessage } from 'ai'

export type AgentRunFrameSink = {
  frame: (raw: string) => void
  // Called once, after the run's terminal frame has been delivered.
  done: () => void
}

export type TriggerRunParams = {
  // Actor for this turn. Tools and credentials always resolve as this user.
  userId: string
  // Durable conversation owner when a shared external thread is continued by
  // another teammate. Defaults to `userId`.
  conversationOwnerUserId?: string
  /**
   * The turn carries a person's own words, such as their answer to a question, so it
   * acts as `userId` the way their own message does, whatever its `source`.
   */
  humanTurn?: boolean
  teamId: string | undefined
  sessionId: string
  messages: UIMessage[]
  firstMessage: string
  /** Background shown to the model beside this turn's message, never stored in it. */
  turnContext?: string
  credentialAccess?: AgentCredentialAccess
  /** An agent, not a person, opens this conversation: it starts with less than a person's does. */
  byAgent?: true
  source?: string
  /** Trigger-created conversations list under their Trigger; channel bridges remain chats. */
  trigger?: ConversationTriggerRun
  // 'trigger' (Trigger-fired: no trigger tools, Full Access); interactive
  // channels omit it and default to 'user'.
  origin?: AgentSessionOrigin
  client?: AgentClientMeta
  /** The agent a new conversation runs on, already checked against the caller. */
  runtimeId?: string
  /** The model and effort a new conversation starts with, already checked against its agent. */
  initialSessionConfig?: RuntimeDefaults
  /** The Bot a new conversation starts under, already checked against the caller: its credentials and mode apply. */
  parentSessionId?: string
  webhookId?: string // nuphos_ask's webhook_id, already checked.
  locale?: string
  slackReply?: SlackReplyToolContext
  larkReply?: LarkReplyToolContext
  frameSink?: AgentRunFrameSink
  /** The connection dropped with the turn left to the runtime. */
  onPromptLost?: (prompt: LostPrompt) => void
  /** A refused turn is not recorded as interrupted; the caller requeues its messages. */
  clientResendsRefusal?: boolean
  /** An agent out of usage is not recorded either; the caller requeues its messages. */
  waitsOutUsage?: boolean
  /** The channels whose posts this turn answers. */
  channelIds?: string[]
  /** Only channel posts started this turn: its end is not pushed to the owner. */
  channelWoken?: boolean
  /** Only Trigger fires started this turn: a plain finish is not pushed to the owner. */
  triggerWoken?: boolean
  /** No message in the turn came from a person or a human answer. */
  internalWoken?: boolean
}

export type AgentRunOutcome = {
  status: 'completed' | 'paused' | 'failed'
  finishReason?: string
  pauseReason?: string
}

export type ClaimOrEnqueueArgs = {
  userId: string
  sessionId: string
  message: PendingUserMessage
  actorUserId?: string
}

export type ChannelTurnArgs = ClaimOrEnqueueArgs & {
  onQueued?: (activeActorUserId?: string) => Promise<void>
}

export type ClaimOrEnqueueResult =
  | { mode: 'run'; release: () => void; carried: PendingUserMessage[] }
  | { mode: 'queued'; activeActorUserId?: string }
  // The caller must surface that this message could not be parked.
  | { mode: 'dropped' }

export type QueuedTurnTiming = { pollMs: number; timeoutMs: number }

export type QueuedTurnResult =
  | { mode: 'run'; release: () => void; carried: PendingUserMessage[] }
  // Another turn drained the message and answers it.
  | { mode: 'taken' }
  // It never got a turn; it is off the queue so it cannot surface later.
  | { mode: 'expired' }

export type ChannelTurnResult = QueuedTurnResult | { mode: 'dropped' }

export type TurnRunner = {
  runAgentForTrigger: (params: TriggerRunParams) => Promise<AgentRunOutcome>
  claimAgentRunOrEnqueue: (args: ClaimOrEnqueueArgs) => Promise<ClaimOrEnqueueResult>
  admitChannelTurn: (args: ChannelTurnArgs, timing?: QueuedTurnTiming) => Promise<ChannelTurnResult>
  claimAgentRunForSession: (userId: string, sessionId: string) => Promise<(() => void) | null>
  hasActiveAgentRunForSession: (userId: string, sessionId: string) => Promise<boolean>
  launchQueuedChatTurn: (
    conversation: AgentConversation,
    item: PendingUserMessage & { chat: QueuedChatTurn },
    release: () => void,
  ) => Promise<void>
}

let defaults: TurnRunner | undefined
let overrides: Partial<TurnRunner> | undefined

/** Called by the application entry point, before workers or bridges start. */
export function configureTurnRunner(runner: TurnRunner): void {
  defaults = runner
}

function resolve<K extends keyof TurnRunner>(name: K): TurnRunner[K] {
  const method = overrides?.[name] ?? defaults?.[name]

  if (!method) throw new Error(`Turn runner is not configured for ${name}`)

  return method
}

// Some bridges capture individual methods at import time. Resolve each at call time.
export const turnRunner: TurnRunner = {
  runAgentForTrigger: (...args) => resolve('runAgentForTrigger')(...args),
  claimAgentRunOrEnqueue: (...args) => resolve('claimAgentRunOrEnqueue')(...args),
  admitChannelTurn: (...args) => resolve('admitChannelTurn')(...args),
  claimAgentRunForSession: (...args) => resolve('claimAgentRunForSession')(...args),
  hasActiveAgentRunForSession: (...args) => resolve('hasActiveAgentRunForSession')(...args),
  launchQueuedChatTurn: (...args) => resolve('launchQueuedChatTurn')(...args),
}

/** Legacy suite overrides. Prefer passing a runner directly to the consumer. */
export function installTurnRunner(fake: Partial<TurnRunner>): void {
  overrides = fake
}

export function resetTurnRunner(): void {
  overrides = undefined
}

const HUMAN_WAKE_SENDERS = new Set([
  'nuphos:decision',
  'nuphos:browser',
  'nuphos:credentials',
  'nuphos:fallback',
])

/**
 * Whether a queued turn message came from a person (a direct user prompt, an Inbox
 * decision answer, a browser hand-back, a credential selection, or a runtime-fallback
 * continuation of the owner's interrupted turn) rather than an internal background wake
 * (sub-task report, Trigger, scheduled work, resource webhook).
 */
export function isHumanWake(message: {
  answers?: unknown
  metadata?: { sender?: { type?: string; id?: string } }
}): boolean {
  const sender = message.metadata?.sender

  return (
    Boolean(message.answers) ||
    sender?.type === 'user' ||
    (sender?.type === 'system' &&
      typeof sender.id === 'string' &&
      HUMAN_WAKE_SENDERS.has(sender.id))
  )
}
