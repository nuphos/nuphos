import { useState } from 'react'
import { flushSync } from 'react-dom'

import { CONVERSATION_TAIL_LIMIT } from '../agent/panel/taskTranscript'

import { usePostJump } from './postJump'

import type { AgentPersistedMessage } from '../../api'

/**
 * Where the drawn posts start. Opening draws the latest only, as a Task does: drawing every post
 * held the click that opened the chat (#4382). The rest are drawn on request, or for a link to one.
 *
 * For a reader `scrolledUp` from the end, the first drawn post stays until they are back: dropping it
 * as another lands would move what they read, and at the very top the browser cannot make up for it.
 */
export function useRecentPosts(
  messages: AgentPersistedMessage[],
  channelId: string,
  scrolledUp: boolean,
) {
  // The chat whose posts are all drawn: another chat opens with its latest again.
  const [whole, setWhole] = useState<string>()
  const [first, setFirst] = useState<{ channelId: string; id?: string }>()
  const latest = Math.max(0, messages.length - CONVERSATION_TAIL_LIMIT)
  // A first post no longer loaded (useChannel's TAIL) keeps all that still is.
  const held =
    scrolledUp && first?.channelId === channelId
      ? Math.max(
          0,
          messages.findIndex((message) => message.id === first.id),
        )
      : latest
  const from = whole === channelId ? 0 : Math.min(held, latest)
  const jump = usePostJump(channelId)

  if (from > 0 && jump && messages.slice(0, from).some((message) => message.id === jump))
    setWhole(channelId)
  if (first?.channelId !== channelId || first.id !== messages[from]?.id)
    setFirst({ channelId, id: messages[from]?.id })

  const showEarlier = () => {
    const top = messages[from]?.id

    flushSync(() => setWhole(channelId))
    // The post that was first stays where the reader was, with the earlier ones above it.
    if (top) document.querySelector(`[data-post-id="${CSS.escape(top)}"]`)?.scrollIntoView()
  }

  return { from, showEarlier }
}
