import { openInputRequests } from '../../../lib/agentInputRequests.ts'

import type { AgentConversation, AgentInputRequest } from '../../../api/agent-types'

/**
 * An open question a message can answer. A `secret` one (category `credential`)
 * is answered in its secure card, never by typing in the chat.
 */
export type ReplyQuestion = {
  id: string
  question: string
  /** The markdown the agent wrote to decide from. */
  body?: string
  options?: string[]
  multiSelect?: boolean
  questions?: AgentInputRequest['questions']
  files?: string[]
  secret?: true
  secretName?: string
  /** The details a secure card asks for together, and the site they are entered on. */
  fields?: AgentInputRequest['fields']
  site?: string
  /** A secure card whose value is sealed for a connector instead of written to a file. */
  forConnector?: true
  /** The providers an `integration` request asks to connect. */
  providers?: string[]
  /** The member's own credential an `integration` request asks for. */
  credentials?: AgentInputRequest['credentials']
  /** The desktop a `computer` request hands over. */
  desktop?: AgentInputRequest['desktop']
  /** When its owner snoozed it out of their Inbox until. */
  snoozedUntil?: string
}

/** A question card as the transcript shows it. */
export type DecisionCardRef = {
  toolCallId: string
  /** The request id the tool result names, when it differs from the call id. */
  requestId?: string
  question?: string
  options?: string[]
  /** A secure input card's secret. */
  secretName?: string
}

/** One open request as a question; a `credential` one is a secret. */
export function requestQuestion({
  id,
  question,
  body,
  options,
  multiSelect,
  questions,
  files,
  category,
  secretName,
  fields,
  site,
  forConnector,
  providers,
  credentials,
  desktop,
  snoozedUntil,
}: Pick<
  AgentInputRequest,
  | 'id'
  | 'question'
  | 'body'
  | 'options'
  | 'multiSelect'
  | 'questions'
  | 'files'
  | 'category'
  | 'secretName'
  | 'fields'
  | 'site'
  | 'forConnector'
  | 'providers'
  | 'credentials'
  | 'desktop'
  | 'snoozedUntil'
>): ReplyQuestion {
  return {
    id,
    question,
    ...(body && { body }),
    ...(options && { options }),
    ...(multiSelect && { multiSelect }),
    ...(questions?.length && { questions }),
    ...(files?.length && { files }),
    ...(category === 'credential' && { secret: true as const }),
    ...(secretName && { secretName }),
    ...(secretName && fields?.length && site && { fields, site }),
    ...(secretName && forConnector && fields === undefined && { forConnector }),
    ...(category === 'integration' && providers?.length && { providers }),
    ...(category === 'integration' && credentials?.length && { credentials }),
    ...(category === 'computer' && desktop && { desktop }),
    ...(snoozedUntil && { snoozedUntil }),
  }
}

/** A conversation's open questions, oldest first. */
export function conversationQuestions(
  conversation: Pick<AgentConversation, 'inputRequests'>,
): ReplyQuestion[] {
  return openInputRequests(conversation).map(requestQuestion)
}

const sameOptions = (a?: readonly string[], b?: readonly string[]) =>
  !a || !b || (a.length === b.length && a.every((option, index) => option === b[index]))

/**
 * The open request a question card asked: the one with the card's call id, else (a
 * native runtime's transcript keeps its own id) the oldest asking the same question
 * with the same options. A secret also needs the same secret name where the request
 * keeps one, and two open requests it could be is a tie that matches neither, so a
 * value never goes to the wrong one. The chat, side panel, Inbox and jump to question all use it.
 */
export function matchInputRequest(
  card: DecisionCardRef,
  questions: readonly ReplyQuestion[],
): ReplyQuestion | undefined {
  const byId = questions.find((open) => open.id === card.toolCallId || open.id === card.requestId)

  if (byId || card.question === undefined) return byId
  const same = questions.filter(
    (open) => open.question === card.question && sameOptions(open.options, card.options),
  )

  if (card.secretName === undefined) return same[0]
  const named = same.filter((open) => !open.secretName || open.secretName === card.secretName)

  return named.length === 1 ? named[0] : undefined
}

/** What a card's answer names as decisionReplyTo: its request, else its own call id. */
export function cardReplyId(
  card: DecisionCardRef,
  questions: readonly ReplyQuestion[] | undefined,
): string {
  return (questions && matchInputRequest(card, questions)?.id) ?? card.toolCallId
}

/**
 * Whether a decision card takes an answer, and if not, why. The open-question record
 * alone decides, as it does for the Inbox: a question in it stays answerable after
 * later messages and while a turn runs, and one it no longer lists (answered or
 * withdrawn) is closed, wherever its card sits. `loading` until the record is listed.
 */
export type CardAnswerState = 'open' | 'closed' | 'loading' | 'offline'

export function cardAnswerState(
  card: DecisionCardRef,
  openQuestions: readonly ReplyQuestion[] | undefined,
  canReply: boolean,
): CardAnswerState {
  if (!canReply) return 'offline'
  if (!openQuestions) return 'loading'

  return matchInputRequest(card, openQuestions) ? 'open' : 'closed'
}
