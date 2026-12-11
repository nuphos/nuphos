import { useLayoutEffect, useState } from 'react'

import type { CSSProperties, RefObject } from 'react'

/**
 * Where the held desktop goes: the area under the header of the view the card is in, so the
 * sidebar and that view's header stay in view. Every view draws that area with `HeaderEdge`.
 * When the view is hidden or squeezed to nothing (an expanded dock), `onHidden` runs: a desktop
 * no one can see is not held.
 */
export function useHostPane(
  host: RefObject<HTMLElement | null>,
  holding: boolean,
  onHidden: () => void,
): CSSProperties | undefined {
  const [rect, setRect] = useState<CSSProperties>()

  useLayoutEffect(() => {
    const pane = holding ? host.current?.closest('.header-edge') : null

    if (!pane) return
    const measure = () => {
      const { top, left, width, height } = pane.getBoundingClientRect()

      if (!width || !height) onHidden()
      else setRect({ top, left, width, height })
    }
    const observer = new ResizeObserver(measure)

    measure()
    observer.observe(pane)

    return () => {
      observer.disconnect()
    }
    // onHidden is a new function each render; the pane and the hold are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
