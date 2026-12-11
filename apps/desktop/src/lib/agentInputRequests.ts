import { t } from '../i18n/index.ts'

import type { AgentConversation, AgentInputRequest } from '../api/agent-types.ts'

/** A conversation's open questions, oldest first. */
export function openInputRequests(
  conversation: Pick<AgentConversation, 'inputRequests'>,
): AgentInputRequest[] {
  return (conversation.inputRequests ?? [])
    .filter((request) => request.status === 'open')
    .sort((a, b) => a.askedAt.localeCompare(b.askedAt))
}

/** Shown beside a row's title when the conversation waits on several questions; one shows none. */
export function openQuestionCount(open: number): string | null {
  return open > 1 ? t('{count} questions', { count: open }) : null
}

export function botIsOnboarding(conversation: Pick<AgentConversation, 'botOnboarding'>): boolean {
  return conversation.botOnboarding === 'pending' || conversation.botOnboarding === 'active'
}

/** Chat keeps all questions; work surfaces exclude initial setup preferences. */
export function attentionInputRequests(
  conversation: Pick<AgentConversation, 'inputRequests' | 'botOnboarding'>,
): AgentInputRequest[] {
  return openInputRequests(conversation).filter(
    (request) => !botIsOnboarding(conversation) || request.category !== 'preference',
  )
}

/** Its owner set it aside until a time still to come. */
export const isSnoozed = (request: Pick<AgentInputRequest, 'snoozedUntil'>, now: number) =>
  Boolean(request.snoozedUntil && Date.parse(request.snoozedUntil) > now)

/** When a question snoozed until a time still to come comes back; none once that time has passed. */
export const snoozedUntil = (request: Pick<AgentInputRequest, 'snoozedUntil'>, now = Date.now()) =>
  isSnoozed(request, now) ? request.snoozedUntil : undefined

/**
 * The questions that say "Needs your input" now: a snoozed one stays open and
 * answerable in the chat, but signals nothing until its time comes.
 */
export function waitingInputRequests(
  conversation: Pick<AgentConversation, 'inputRequests' | 'botOnboarding'>,
  now = Date.now(),
): AgentInputRequest[] {
  return attentionInputRequests(conversation).filter((request) => !isSnoozed(request, now))
}
