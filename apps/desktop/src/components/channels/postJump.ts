import { useEffect, useSyncExternalStore } from 'react'

import { jumpTo } from '../agent/panel/jumpTo.ts'

type Jump = { postId: string; reply: boolean }

/** The post a channel opens at, by channel: set just before a link to that post opens it. */
const jumps = new Map<string, Jump>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/**
 * Opens the channel's next view at this post rather than at its bottom; with `reply`,
 * also starts a reply to it.
 */
export function openChannelAtPost(channelId: string, postId: string, { reply = false } = {}) {
  jumps.set(channelId, { postId, reply })
  for (const listener of listeners) listener()
}

/** The channel opens as it stands: the post is nowhere to be read. */
export function dropPostJump(channelId: string) {
  jumps.delete(channelId)
  for (const listener of listeners) listener()
}

/** The post the channel is to open at, until it is taken. */
export function usePostJump(channelId: string): string | undefined {
  return useSyncExternalStore(subscribe, () => jumps.get(channelId)?.postId)
}

/**
 * Opened from a link to a post: the drawn chat goes there once it has settled
 * at its bottom. One not loaded waits for useChannel, which reads further back for it.
 */
export function useOpenAtPost(
  channelId: string,
  loaded: { id: string }[],
  onReply: (postId: string) => void,
) {
  const postId = usePostJump(channelId)
  const ready = postId !== undefined && loaded.some((post) => post.id === postId)

  useEffect(() => {
    const jump = jumps.get(channelId)

    if (!ready || jump?.postId !== postId) return
    jumps.delete(channelId)
    // At once: a glide has not left the bottom yet when the posts just drawn change the chat's
    // size, and a chat still at its bottom is kept there (useStickToBottom).
    requestAnimationFrame(() => jumpTo(jump.postId, 'instant'))
    if (jump.reply) onReply(jump.postId)
  }, [postId, ready, channelId, onReply])
}
