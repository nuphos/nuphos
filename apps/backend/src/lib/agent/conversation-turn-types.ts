import type { ConversationTriggerRun } from './conversation-trigger-run'
import type { AgentConversation } from './db'
import type { MessageMetadata } from './message-metadata'
import type { PendingUserMessage } from './pending-messages'

/** A message delivered to a conversation, to run as one of its turns. */
export type ConversationTurn = {
  /** The conversation's owner, whose queue the message joins. */
  userId: string
  /**
   * The member whose answer to a question this resource event carries. When they
   * are not the owner, its turn runs as them, alone, as their own message does.
   */
  actorUserId?: string
  teamId: string
  targetSessionId: string
  messageId: string
  locale: string
  /** The Trigger fire this turn answers, when it came from one. */
  trigger?: ConversationTriggerRun
  // `answers`: the question this message answers, when it carries a person's answer to one.
} & Pick<PendingUserMessage, 'answers' | 'speaksIn'>

export type TurnArgs = [
  data: ConversationTurn,
  target: AgentConversation,
  renderedText: string,
  source: 'agent.thread' | 'agent.resource',
  metadata: MessageMetadata,
]

export type DeliveredTo = Pick<ConversationTurn, 'userId' | 'teamId' | 'targetSessionId'> & {
  locale?: string
}
