import { logError } from '@/lib/observability'
import { boardWakes } from '@/models/board-wakes'

import { isBoardWake } from './pending-message-types'

import type { PendingUserMessage } from './pending-messages'
import type { BoardWakeStatus } from '@/models/board-wakes'

/** A turn cut off by a restart is counted as run first, so a failure also replaces 'delivered'. */
export async function finishBoardWake(id: string, status: Exclude<BoardWakeStatus, 'queued'>) {
  await boardWakes().updateOne(
    { _id: id, ...(status === 'delivered' ? { status: 'queued' } : {}) },
    { $set: { status }, $currentDate: { updatedAt: true } },
  )
}

export async function recordBoardWakeOutcomes(
  target: { teamId?: string; targetSessionId: string },
  messages: readonly PendingUserMessage[],
  status: Exclude<BoardWakeStatus, 'queued'>,
) {
  for (const { id } of messages.filter(isBoardWake))
    // The turn itself is settled; a receipt that cannot be written must not fail it.
    await finishBoardWake(id, status).catch((error: unknown) => {
      logError('agent.board_wake.outcome_failed', error, {
        message_id: id,
        session_id: target.targetSessionId,
      })
    })
}
