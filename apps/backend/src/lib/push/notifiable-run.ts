import { isBot } from '@/lib/agent/db/read-state'

import type { PushConversation } from './notification-identity'
import type { TurnOutcome } from './turn-outcome'

export type NotifiableRun = {
  userId: string
  sessionId: string
  createdAt: number
  frames: readonly string[]
  abortController: { signal: { aborted: boolean } }
  awaitingAuthorization?: boolean
  awaitingDecision?: string
  approvalPushed?: boolean
  activityRecorded?: Promise<unknown>
  trace?: { userId: string; teamId?: string; method?: string }
  channelWoken?: boolean // see AgentRun.channelWoken
  internalWoken?: boolean // see AgentRun.internalWoken
  triggerWoken?: boolean // see AgentRun.triggerWoken
  turnStartedAt?: number // see AgentRun.turnStartedAt
  humanJoined?: boolean // see AgentRun.humanJoined
}

/**
 * Background / internal wakes: either `conversation-turn.ts` saw no human message or human
 * answer in the batch (`internalWoken`), or the runtime started an autonomous turn (`RUNTIME`).
 * Owner-initiated turns — direct chat (`POST`/`QUEUED`), Inbox answers, browser hand-back,
 * credential picks, and owner failed-turn retries — are not internal and still push, and
 * neither is a turn a person steered into.
 */
const isInternalTurn = (run: Pick<NotifiableRun, 'internalWoken' | 'trace' | 'humanJoined'>) =>
  !run.humanJoined && (run.internalWoken === true || run.trace?.method === 'RUNTIME')

/**
 * A card with `channelId` already pushed via `askInChannel`, so only an unnotified
 * open card asked during this turn makes a quiet normal end push.
 */
function hasUnnotifiedQuestion(
  run: Pick<NotifiableRun, 'createdAt' | 'turnStartedAt'>,
  conversation: Pick<PushConversation, 'inputRequests'> | null,
): boolean {
  const since = run.turnStartedAt ?? run.createdAt

  return (conversation?.inputRequests ?? []).some(
    (request) =>
      request.status === 'open' &&
      !request.channelId &&
      new Date(request.askedAt).getTime() >= since,
  )
}

/**
 * Silence never hides approvals, errors, or plans discovered outside MCP. A turn woken only
 * by Triggers ends quietly in any conversation, and so does a Bot's internal turn; either
 * still reaches the owner with an @mention or a decision card.
 */
export function silentEnd(
  outcome: TurnOutcome,
  plan: number | null,
  run: Pick<
    NotifiableRun,
    | 'createdAt'
    | 'channelWoken'
    | 'internalWoken'
    | 'triggerWoken'
    | 'turnStartedAt'
    | 'trace'
    | 'humanJoined'
  >,
  conversation: Pick<PushConversation, 'kind' | 'avatar' | 'inputRequests'> | null,
): boolean {
  if (outcome.kind !== 'finished' || plan !== null) return false
  if (run.channelWoken || !outcome.text.trim()) return true

  return (
    (run.triggerWoken === true || (isBot(conversation) && isInternalTurn(run))) &&
    !hasUnnotifiedQuestion(run, conversation)
  )
}
