import { logError } from '@/lib/observability'

import { cardsOnSameScreen } from './db/one-card-per-desktop'
import { answerDecision } from './decision-answer'

type Answer = Parameters<typeof answerDecision>[0]

/**
 * Answers a question, and when its owner answers a `computer` card, the owner's other open cards
 * for the same screen too: the Inbox lists one card per screen, so answering it answers them all.
 */
export async function answerWithSameScreen(args: Answer): Promise<void> {
  await answerDecision(args)
  const desktop = args.conversation.inputRequests?.find(
    (request) => request.id === args.requestId,
  )?.desktop

  if (!desktop || args.byAgent || args.actor.id !== args.conversation.userId) return
  for (const other of await cardsOnSameScreen(args.conversation, desktop))
    await answerDecision({ ...args, ...other, expectedVersion: undefined }).catch(
      (error: unknown) => logError('agent.decision.same_screen_failed', error),
    )
}
