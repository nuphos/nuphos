import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

import { useComposerOverlay } from '../agent/panel/composerOverlay'
import { AUTO_SCROLL_BOTTOM_THRESHOLD } from '../agent/panel/model'

import { stillStuck } from './followBottom'

import type { RefObject } from 'react'

/**
 * Keeps a scroller at its bottom while it or its content changes size (a post,
 * the typing bubble, an image or code block that lays out later, a taller
 * composer), as long as the reader is at or near the bottom, with the same
 * threshold a conversation uses. Only the reader scrolling up lets go
 * (stillStuck). Returns a jump back.
 *
 * Its end keeps room for the bars floating above `composer` (a status banner),
 * so the newest post stays whole above them.
 *
 * While it follows, the bottom is the anchor, so the browser's scroll anchoring
 * is off: when a full chat drops its oldest post as a reply lands, anchoring
 * would move the view up by that post, which reads as the reader leaving.
 */
export function useStickToBottom(
  ref: RefObject<HTMLDivElement | null>,
  composer: HTMLElement | null,
) {
  const stuck = useRef(true)
  const lastTop = useRef(0)
  const room = useComposerOverlay(composer)

  // The scroller's box shrinks by it, so a reader at the bottom stays there.
  useLayoutEffect(() => {
    if (ref.current) ref.current.style.paddingBottom = `calc(1rem + ${String(room)}px)`
  }, [ref, room])

  // At the bottom in the commit that shows the posts, before the frame: the observer below
  // reports only after the frame starts, so an opened chat showed its oldest posts first.
  useLayoutEffect(() => {
    const scroller = ref.current

    if (scroller) follow(scroller, stuck, lastTop)
  })

  useEffect(() => {
    const scroller = ref.current
    const content = scroller?.firstElementChild

    if (!scroller || !content) return
    lastTop.current = scroller.scrollTop
    const onScroll = () => settle(scroller, stuck, lastTop)
    const sizes = new ResizeObserver(() => follow(scroller, stuck, lastTop))

    scroller.style.overflowAnchor = stuck.current ? 'none' : ''
    scroller.addEventListener('scroll', onScroll, { passive: true })
    sizes.observe(content)
    sizes.observe(scroller)

    return () => {
      scroller.removeEventListener('scroll', onScroll)
      sizes.disconnect()
    }
  }, [ref])

  return useCallback(() => {
    const scroller = ref.current

    stuck.current = true
    if (!scroller) return
    scroller.style.overflowAnchor = 'none'
    scroller.scrollTop = scroller.scrollHeight
  }, [ref])
}

/**
 * Whether the view still follows the bottom, from where the reader has it now (stillStuck). A
 * scroll event fires only with the next frame, so a render or resize before it reads the position
 * itself: otherwise a reader who just scrolled up was pulled back down.
 */
function settle(scroller: HTMLElement, stuck: RefObject<boolean>, lastTop: RefObject<number>) {
  const top = scroller.scrollTop
  const near = nearBottom(scroller)

  stuck.current = stillStuck(stuck.current, near, top, lastTop.current)
  scroller.style.overflowAnchor = stuck.current ? 'none' : ''
  lastTop.current = top
}

function follow(scroller: HTMLElement, stuck: RefObject<boolean>, lastTop: RefObject<number>) {
  settle(scroller, stuck, lastTop)
  if (stuck.current) scroller.scrollTop = scroller.scrollHeight
}

function nearBottom(scroller: HTMLElement) {
  return (
    scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <=
    AUTO_SCROLL_BOTTOM_THRESHOLD
  )
}

/**
 * A ref for the reply row, which grows the composer by its height and the chat
 * above gives that up. A reader scrolled up keeps the lines that ended at the
 * composer, not the ones at the top (#3542): the chat scrolls by the row's
 * height as it opens and back as it closes. At the bottom the chat already
 * follows (useStickToBottom), so closing leaves it there.
 */
export function useKeepLinesAboveRow(ref: RefObject<HTMLDivElement | null>) {
  return useCallback(
    (row: HTMLDivElement | null) => {
      const scroller = ref.current

      if (!scroller || !row) return
      const height = row.offsetHeight

      scroller.scrollTop += height

      return () => {
        if (!nearBottom(scroller)) scroller.scrollTop -= height
      }
    },
    [ref],
  )
}
