import type { PendingUserMessage } from './pending-message-types'

/**
 * The teammate who caused this resource event by answering a question or handing
 * the browser back, when they are not the conversation's owner: its turn runs as
 * them. Nuphos stamps every other resource event with the owner.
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

/** An app send, or a teammate's answer or hand-back, runs as its own turn. */
export const runsAlone = (message: PendingUserMessage, ownerUserId: string): boolean =>
  message.chat !== undefined || teammateAnswerer(message, ownerUserId) !== undefined
