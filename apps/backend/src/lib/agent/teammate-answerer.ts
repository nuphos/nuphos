import type { PendingUserMessage } from './pending-message-types'

/**
 * The teammate whose answer to a question this resource event carries, when
 * someone other than the conversation's owner answered it: its turn runs as them.
 * Nuphos stamps every other resource event with the owner.
 */
export function teammateAnswerer(
  message: Pick<PendingUserMessage, 'source' | 'actorUserId'>,
  ownerUserId: string,
): string | undefined {
  return message.source === 'agent.resource' &&
    message.actorUserId &&
    message.actorUserId !== ownerUserId
    ? message.actorUserId
    : undefined
}

/** An app send, or a teammate's answer to a question, runs as its own turn. */
export const runsAlone = (message: PendingUserMessage, ownerUserId: string): boolean =>
  message.chat !== undefined || teammateAnswerer(message, ownerUserId) !== undefined
