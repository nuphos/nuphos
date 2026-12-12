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
  trace?: { requestId?: string; userId: string; teamId?: string }
  channelWoken?: boolean // see AgentRun.channelWoken
  quietWhenNoPost?: boolean
}

export function quietCompletion(
  outcome: TurnOutcome,
  run: NotifiableRun,
  conversation: { lastChannelPostTurnKey?: string } | null,
): boolean {
  if (outcome.kind !== 'finished') return false
  if (!outcome.text.trim()) return true
  if (!run.quietWhenNoPost || outcome.sentMessage) return false
  const key = run.trace?.requestId

  return !key || conversation?.lastChannelPostTurnKey !== key
}
