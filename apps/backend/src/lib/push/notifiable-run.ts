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
  trace?: { userId: string; teamId?: string }
  channelWoken?: boolean // see AgentRun.channelWoken
}

/**
 * A Bot reaches people through channel_post (notePost), decision cards, plans,
 * approvals and failures — never through the closing text of its own turn.
 * A card with `channelId` already pushed via `askInChannel`, so only an unnotified
 * open card asked during this turn makes a Bot's normal end push.
 */
function hasUnnotifiedQuestion(
  run: Pick<NotifiableRun, 'createdAt'>,
  conversation: Pick<PushConversation, 'inputRequests'> | null,
): boolean {
  return (conversation?.inputRequests ?? []).some(
    (request) =>
      request.status === 'open' &&
      !request.channelId &&
      new Date(request.askedAt).getTime() >= run.createdAt,
  )
}

/** Silence never hides approvals, errors, or plans discovered outside MCP. */
export function silentEnd(
  outcome: TurnOutcome,
  plan: number | null,
  run: Pick<NotifiableRun, 'createdAt' | 'channelWoken'>,
  conversation: Pick<PushConversation, 'kind' | 'avatar' | 'inputRequests'> | null,
): boolean {
  if (outcome.kind !== 'finished' || plan !== null) return false
  if (run.channelWoken || !outcome.text.trim()) return true

  return isBot(conversation) && !hasUnnotifiedQuestion(run, conversation)
}
