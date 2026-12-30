import { isTurnRevoked } from '@/lib/agent/db'
import { ACCESS_REMOVED_REASON } from '@/lib/agent/devices/local-runtime/protocol'
import { agentHostAway } from '@/lib/claude-code-preview/openab-acp-connect'
import { OpenAbConnectionLostError } from '@/lib/claude-code-preview/openab-acp-errors'
import { RunHandoff } from '@/lib/lifecycle'

export const HANDED_OFF = Symbol('handed-off')
export const HANDED_OFF_TOOL_ERROR =
  'Nuphos restarted before this tool reported back. The agent kept running; its reply continues below.'
export const CONNECTION_LOST_TOOL_ERROR =
  'The connection to the agent dropped before this tool reported back. The agent kept running; its reply continues below once it reconnects.'

/**
 * The runtime keeps an admitted turn running when its transport drops, and the
 * session observer reattaches and carries the rest as an autonomous run. Only
 * a prompt the runtime accepted has that owner; a drop during initialize,
 * session setup, or before admission stays an actionable failure.
 */
export function lostToReattach(error: unknown, signal: AbortSignal): boolean {
  return error instanceof OpenAbConnectionLostError && error.admitted && !signal.aborted
}

/** Settles only when a draining replica lets go of the turn; a user stop still cancels it. */
export function handedOff(signal: AbortSignal): Promise<typeof HANDED_OFF> {
  return new Promise((resolve) => {
    const settle = () => {
      if (signal.reason instanceof RunHandoff) resolve(HANDED_OFF)
    }

    if (signal.aborted) settle()
    else signal.addEventListener('abort', settle, { once: true })
  })
}

/**
 * Computer access ending withholds the prompt, closes the runtime connection or refuses the next
 * one. No one pressed Stop, so the run is aborted as if someone had. Unsharing closes the stream
 * before the turn is marked revoked; removing the computer drops the whole connection after it.
 */
export function stopOnAccessRemoval<T extends { unsent?: boolean; stopReason?: string }>(
  prompt: Promise<T>,
  state: { current: () => { abortController: AbortController } },
  sessionId: string,
  turnKey: string,
) {
  return prompt.then(
    (result) => {
      if (result.unsent) state.current().abortController.abort()

      return result
    },
    async (error: unknown) => {
      // A connection lost before the prompt arrives wrapped, as an agent host away.
      const cause = error instanceof Error && error.cause ? error.cause : error
      const lost = cause instanceof OpenAbConnectionLostError ? cause : undefined

      if (
        lost?.reason !== ACCESS_REMOVED_REASON &&
        !((lost || agentHostAway(error)) && (await isTurnRevoked(sessionId, turnKey)))
      )
        throw error
      state.current().abortController.abort()

      return { stopReason: 'cancelled', unsent: !lost?.admitted }
    },
  )
}
