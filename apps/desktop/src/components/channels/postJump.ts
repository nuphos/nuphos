import { useEffect, useSyncExternalStore } from 'react'

import { jumpTo } from '../agent/panel/jumpTo.ts'

import { nearBottom } from './followBottom.ts'

import type { RefObject } from 'react'

type Jump = { postId: string; reply: boolean }

/** The post a channel opens at, by channel: set just before a link to that post opens it. */
const jumps = new Map<string, Jump>()
/**
 * Channels opened at a post whose reader has not reached the newest one yet: still on its way
 * to the post (`jumping`, drawn at the bottom first), or there (`reading`).
 */
const behind = new Map<string, 'jumping' | 'reading'>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function notify() {
  for (const listener of listeners) listener()
}

/**
 * Opens the channel's next view at this post rather than at its bottom; with `reply`,
 * also starts a reply to it.
 */
export function openChannelAtPost(channelId: string, postId: string, { reply = false } = {}) {
  jumps.set(channelId, { postId, reply })
  behind.set(channelId, 'jumping')
  notify()
}

/** A jump not taken yet is off: the post is nowhere to be read, or its reader left. */
export function dropPostJump(channelId: string) {
  if (!jumps.delete(channelId)) return
  behind.delete(channelId)
  notify()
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
    requestAnimationFrame(() => {
      jumpTo(jump.postId, 'instant')
      if (!behind.has(channelId)) return
      behind.set(channelId, 'reading')
      notify()
    })
    if (jump.reply) onReply(jump.postId)
  }, [postId, ready, channelId, onReply])
}

/**
 * Whether the channel's newest posts have been on screen. One opened at an older post is caught
 * up only once its reader gets to the bottom; until then what is below stays unread.
 */
export function useCaughtUp(channelId: string, ref: RefObject<HTMLElement | null>): boolean {
  const state = useSyncExternalStore(subscribe, () => behind.get(channelId))

  useEffect(() => {
    const scroller = ref.current

    if (state !== 'reading' || !scroller) return
    // A chat behind another page has no size, which is not its bottom.
    const check = () => {
      if (!scroller.clientHeight || !nearBottom(scroller)) return
      behind.delete(channelId)
      notify()
    }
    const sizes = new ResizeObserver(check)

    check()
    scroller.addEventListener('scroll', check, { passive: true })
    sizes.observe(scroller)

    return () => {
      scroller.removeEventListener('scroll', check)
      sizes.disconnect()
    }
  }, [state, channelId, ref])

  return state === undefined
}
