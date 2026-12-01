import { useLayoutEffect, useState } from 'react'

import type { CSSProperties, RefObject } from 'react'

/**
 * Where the chat pane and the panel beside it are while the desktop is held, so the
 * takeover runs to the window edge and leaves the sidebar in view; the whole window outside one.
 */
export function useChatPane(host: RefObject<HTMLElement | null>, holding: boolean): CSSProperties {
  const [rect, setRect] = useState<CSSProperties>({ inset: 0 })

  useLayoutEffect(() => {
    const card = holding ? host.current : null
    const pane = card?.closest('[data-takeover-area]') ?? card?.closest('[data-chat-pane]')

    if (!pane) return
    const measure = () => {
      const { top, left, width, height } = pane.getBoundingClientRect()

      setRect({ top, left, width, height })
    }
    const observer = new ResizeObserver(measure)

    measure()
    observer.observe(pane)

    return () => {
      observer.disconnect()
    }
  }, [host, holding])

  return rect
}

/** The desktop's own shape once it shows, so its view fills the frame edge to edge; 16:9 until then. */
export function useDesktopRatio(host: RefObject<HTMLElement | null>, shown: boolean): number {
  const [ratio, setRatio] = useState(16 / 9)

  useLayoutEffect(() => {
    const canvas = shown ? host.current?.querySelector('canvas') : null

    if (!canvas) return
    const observer = new ResizeObserver(() => {
      if (canvas.width && canvas.height) setRatio(canvas.width / canvas.height)
    })

    observer.observe(canvas)

    return () => {
      observer.disconnect()
    }
  }, [host, shown])

  return ratio
}
