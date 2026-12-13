import { createContext } from 'react'

import type { CredentialSelectorControl } from './credentialSections'
import type { DecisionCardRef, ReplyQuestion } from './replyTarget'
import type { DecisionAnswer } from '../../../api/agent-chat-types'
import type { ReactNode } from 'react'

export type ConnectCardContextValue = {
  // The conversation's credential picker; absent where the viewer cannot change it.
  credentials?: CredentialSelectorControl
  /**
   * A card says what it asked, to find its open request when the ids differ.
   * Without one it is a plain message, as when a failed one is sent again.
   */
  send: (text: string, card?: DecisionCardRef) => boolean | void
  /** Answers a card's question: the server wakes the agent that asked it; no message is sent. */
  answer?: (answer: DecisionAnswer, card: DecisionCardRef) => boolean | void | Promise<boolean>
  /** Withdraws a card's question unanswered, telling the agent why when `reason` is given; false when it could not be. */
  dismiss?: (card: DecisionCardRef, reason?: string) => Promise<boolean>
  /** Sets a card's question aside until a time; given only to its owner, whose Inbox it is. */
  snooze?: (card: DecisionCardRef, until: Date) => void
  /** Brings a snoozed card's question back to its owner's Inbox now. */
  unsnooze?: (card: DecisionCardRef) => void
  /** Who asked, drawn first on a question card shown outside the conversation that asked. */
  source?: ReactNode
  // Writes a secret to a file on the agent's runtime and returns its path; absent when read-only.
  saveSecret?: (name: string, value: string) => Promise<string>
  // The conversation's open questions once listed: a card asking one can still be answered.
  openQuestions?: readonly ReplyQuestion[]
  // Shows a question's body in full, where the card is the page it is read on.
  fullBody?: boolean
}

export const ConnectCardContext = createContext<ConnectCardContextValue | null>(null)

/** The conversation a transcript's cards were asked in, and its name, for a card that shows its desktop. */
export const CardConversationContext = createContext<{
  teamId: string
  sessionId: string
  name?: string
} | null>(null)
