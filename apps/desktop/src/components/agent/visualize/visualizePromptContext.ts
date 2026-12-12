import { createContext, useMemo, useState } from 'react'

import { useStableCallback } from '../../../hooks/useStableCallback'

import type { AgentPromptSeed } from '../panel/model'

/** What a visualization or a follow-up chip may do with the conversation's composer. */
export type VisualizePromptActions = {
  /** Sends `text` as the user's next message (after they confirmed it). */
  send: (text: string) => void
  /** Puts `text` at the end of the composer, for the user to edit and send. */
  insert: (text: string) => void
}

/** Null where there is no composer to act on: a read-only chat, a channel, an artifact page. */
export const VisualizePromptContext = createContext<VisualizePromptActions | null>(null)

let nonce = 0

/**
 * A seed of the conversation's own, ahead of the workspace's pending prompt:
 * the composer consumes it like any other seed, so an auto-send waits for a
 * running turn and a refused one lands in the editor.
 */
export function useLocalPromptSeed(
  pending: AgentPromptSeed | null | undefined,
  onPendingConsumed: (() => void) | undefined,
  enabled: boolean,
) {
  const [local, setLocal] = useState<AgentPromptSeed | null>(null)
  const seed = (text: string, autoSend: boolean) =>
    // Far above the workspace's nonces, so the composer never takes one for an old seed.
    setLocal({ text, autoSend, nonce: Date.now() * 1000 + (nonce++ % 1000) })
  const send = useStableCallback((text: string) => seed(text, true))
  const insert = useStableCallback((text: string) => seed(text, false))
  const consumed = useStableCallback(() => {
    if (local) setLocal(null)
    else onPendingConsumed?.()
  })
  const actions = useMemo(() => (enabled ? { send, insert } : null), [enabled, send, insert])

  return { seed: local ?? pending ?? null, consumed, actions }
}
