import type { InputRequest } from './db/pending-decision'
import type { AgentCredentialAccess } from './db/shared'
import type { MessageMetadata } from './message-metadata'
import type { UIMessage } from 'ai'

/** An app send the backend queued. It runs later as its sender's own chat turn,
 *  on the stream the sender's device opened, so only that device runs its tools. */
export type QueuedChatTurn = {
  streamId: string
  message: UIMessage
  locale: string
  localTools: boolean
  /** The sender's client draws the secure input card. */
  secretCard?: boolean
  /** The question this message answers, resolved when the queued turn is admitted. */
  decisionReplyTo?: string
  kubeContext?: string
  diagramId?: string
  currentUrl?: string | null
  credentialAccess?: AgentCredentialAccess
}

export type PendingUserMessage = {
  id: string
  /** Execution principal this instruction is allowed to steer. */
  actorUserId?: string
  metadata?: MessageMetadata
  /** An agent's request queued it, whichever sender `metadata` names. */
  byAgent?: true
  /** Fully rendered for the model by the bridge that received it, so draining
   *  never has to know which channel the message came from. */
  renderedText: string
  source: string
  receivedAt: string
  /** An app send's sender, text and attachments (sentContentHash). Absent on older entries. */
  contentHash?: string
  /** Set for an app send: the turn it starts is a chat turn, never folded into another. */
  chat?: QueuedChatTurn
  /** Times a turn took this message and could not run it. */
  attempts?: number
  /** A runtime that kept refusing it: no replica tries again before this time. */
  retryAfter?: string
  /** When the try that set `retryAfter` was refused: its own releases come just after. */
  refusedAt?: string
  /** When a turn first found its computer offline, or failed to start; reported once that outlasts the grace. */
  offlineSince?: string
  /** When a turn first found its account lookup failing; it has a longer grace of its own. */
  uncheckedSince?: string
  /** Its last try was refused for the usage limit, which resets at `until` when known.
   *  `unknownTries` counts the refusals in a row that had no reset ahead. */
  usageHold?: { until?: string; unknownTries?: number }
  /** The question this notice answers: open again when the notice never runs. */
  answers?: InputRequest
  /** A chat the turn speaks in though no post woke it there, such as a new Bot's first words: it shows the Bot typing. */
  speaksIn?: string
}

// A resource wake-up is only "<event> on <PR>"; the session reads the PR itself.
// One identical to a parked wake-up adds nothing, so it takes no slot. Distinct
// events keep one each, and the parked one keeps its acknowledged id. An app
// message keeps its client id, so a resent copy of one already waiting is the same
// (differentSend tells a different message under that id).
export function wakeUpKey(message: PendingUserMessage): string {
  if (message.source === 'app') return `app ${message.id}`
  const url = message.source === 'agent.resource' ? message.metadata?.resourceUrl : undefined

  return url ? `${url} ${message.renderedText}` : ''
}

/** Another message under a waiting one's id. An entry without a hash cannot tell. */
export const differentSend = (waiting: PendingUserMessage, sent: PendingUserMessage) =>
  Boolean(waiting.contentHash && sent.contentHash && waiting.contentHash !== sent.contentHash)

/** The usage limit holding the queue: its reset only when known, and none once it has passed. */
export function usageHeld(head: PendingUserMessage | undefined) {
  const hold = head?.usageHold
  const until = hold?.until

  if (!hold || (until && Date.parse(until) <= Date.now())) return undefined

  return { reason: 'usage_limit' as const, ...(until ? { until } : {}) }
}

// With no reset to wait for, about 25 hours of tries: longer than a rolling daily allowance.
const UNKNOWN_RESET_TRIES = 30

/** Refused for usage this often in a row with no reset ahead: the next refusal fails the message. */
export const usageTriesSpent = (head: PendingUserMessage | undefined) =>
  (head?.usageHold?.unknownTries ?? 0) >= UNKNOWN_RESET_TRIES

/** An answer keeps its own wait, with its question (#3055). A message out of tries fails. */
export const waitsForUsage = (messages: readonly PendingUserMessage[]) =>
  !messages.some((message) => message.answers) && !usageTriesSpent(messages[0])

/** A chat a turn shows typing in though no post there woke it: an answered question's, or a new Bot's own. */
export const speaksInOf = (message: PendingUserMessage) =>
  message.answers?.channelId ?? message.speaksIn

// Answered in the transcript, so any turn can take them. A channel message
// (Slack, Lark, Discord) is answered in its channel by the handler that got it.
export const TRANSCRIPT_SOURCES = ['agent.thread', 'agent.resource', 'mcp', 'app'] as const

// The queue owner's own messages may predate actor stamping.
export function parkedFor(userId: string, actorUserId: string, sources?: readonly string[]) {
  return (message: PendingUserMessage) =>
    (message.actorUserId === actorUserId || (!message.actorUserId && actorUserId === userId)) &&
    (!sources || sources.includes(message.source))
}
