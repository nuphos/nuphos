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
}

/**
 * Woken only by Triggers, its normal end stays quiet; it reaches the owner with an @mention
 * or a decision card. A card does not push, so a turn that opened one still notifies.
 */
export function quietTriggerEnd(
  run: Pick<NotifiableRun, 'triggerWoken' | 'createdAt'>,
  conversation: { inputRequests?: readonly { status: string; askedAt: Date }[] } | null,
): boolean {
  const asked = (conversation?.inputRequests ?? []).some(
    (request) => request.status === 'open' && new Date(request.askedAt).getTime() >= run.createdAt,
  )

  return run.triggerWoken === true && !asked
}
