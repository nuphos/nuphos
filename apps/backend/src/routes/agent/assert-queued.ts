import { AppError } from '@/lib/errors'

/** Tells a sender why their message is not waiting in the queue. */
export function assertQueued(queued: boolean | 'conflict'): void {
  if (queued === 'conflict')
    throw new AppError(
      409,
      'message_id_conflict',
      'A different message with this id is already waiting. Send it with a new id.',
    )
  if (!queued)
    throw new AppError(
      503,
      'message_queue_unavailable',
      'Could not queue this message. Send it again.',
    )
}
