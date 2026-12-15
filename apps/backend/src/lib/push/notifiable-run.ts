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
  triggerWoken?: boolean // see AgentRun.triggerWoken
  turnStartedAt?: number // see AgentRun.turnStartedAt
}

/**
 * Woken only by Triggers, its normal end stays quiet; it reaches the owner with an @mention
 * or a decision card. A card does not push, so a turn that opened one still notifies.
 */
function quietTriggerEnd(
  run: Pick<NotifiableRun, 'triggerWoken' | 'createdAt' | 'turnStartedAt'>,
  conversation: { inputRequests?: readonly { status: string; askedAt: Date }[] } | null,
): boolean {
  const since = run.turnStartedAt ?? run.createdAt
  const asked = (conversation?.inputRequests ?? []).some(
    (request) => request.status === 'open' && new Date(request.askedAt).getTime() >= since,
  )

  return run.triggerWoken === true && !asked
}

/** Silence never hides approvals, errors, or plans discovered outside MCP. */
export function silentEnd(
  outcome: TurnOutcome,
  plan: number | null,
  run: Pick<NotifiableRun, 'triggerWoken' | 'createdAt' | 'turnStartedAt'>,
  conversation: Parameters<typeof quietTriggerEnd>[1],
): boolean {
  if (outcome.kind !== 'finished' || plan !== null) return false

  return !outcome.text.trim() || quietTriggerEnd(run, conversation)
}
