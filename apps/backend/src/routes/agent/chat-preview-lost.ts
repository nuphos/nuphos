// Names each prompt, so one whose connection dropped before the agent had it can be sent again.
import { randomUUID } from 'node:crypto'

import { queuedHandOff, requeueUnsent } from './chat-preview-run'

import type { PreviewChatTurnArgs, PreviewRunState } from './chat-preview-run'
import type { PendingUserMessage } from '@/lib/agent/pending-messages'

export function previewHandOff(args: PreviewChatTurnArgs, state: PreviewRunState) {
  const handOff = queuedHandOff(args, state)
  const promptId = randomUUID()
  const sentAt = new Date()

  return {
    ...handOff,
    promptId,
    /** The connection dropped: records the turn, and tells the caller how to send it again. */
    lost: async (carried: PendingUserMessage[], record: () => Promise<unknown>) => {
      await record()
      if (!args.onPromptLost) return
      // The send leaves the queue now, so putting it back later makes the only copy.
      // One its sender took back stays gone.
      const theirs = !args.direct && Boolean(args.queued) && !(await handOff.take())
      const turn = theirs ? { ...args, queued: undefined } : args

      args.onPromptLost({
        id: promptId,
        sentAt,
        // A queued send that cannot go back is reported there, so nothing is left to tell either.
        putBack: async () =>
          (await requeueUnsent(turn, carried, [], false, undefined, true)) ||
          (!args.direct && Boolean(args.queued)),
      })
    },
  }
}
