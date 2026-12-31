import { recordBoardWakeOutcomes } from './board-wake-outcome'
import { recordFailedFires } from './trigger-failed-runs'
import { recordFiresRan } from './trigger-missed-runs'

import type { PendingUserMessage } from './pending-messages'

type Target = { teamId?: string; targetSessionId: string }

/** A turn ran: its Trigger fires and Board wakes are counted as delivered. */
export async function recordDelivered(target: Target, messages: readonly PendingUserMessage[]) {
  await recordFiresRan(messages)
  await recordBoardWakeOutcomes(target, messages, 'delivered')
}

/** A turn did not run, or was lost: neither a Trigger nor a Board has a sender to tell. */
export async function recordUndelivered(
  target: Target,
  messages: readonly PendingUserMessage[],
  error: unknown,
) {
  await recordFailedFires(error, messages)
  await recordBoardWakeOutcomes(target, messages, 'failed')
}
