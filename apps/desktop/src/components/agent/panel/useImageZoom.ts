import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { reducedMotion, settleZoom } from './imageFlight'
import {
  clickZoomScale,
  FIT_SLACK,
  imageFitScale,
  imageZoomScale,
  keptZoom,
  wheelZoomFactor,
  zoomScrollOffset,
} from './imageZoom'

import type { PageZoomStep } from '../../../api/window-shell'
import type { KeyboardEvent } from 'react'

type Point = { x: number; y: number }
type Size = { width: number; height: number }

const NONE: Size = { width: 0, height: 0 }
const PAN: Record<string, Point> = {
  ArrowLeft: { x: -40, y: 0 },
  ArrowRight: { x: 40, y: 0 },
  ArrowUp: { x: 0, y: -40 },
  ArrowDown: { x: 0, y: 40 },
}

export type ImageZoom = ReturnType<typeof useImageZoom>

/**
 * Zoom and pan for the viewer's still image, shared by its viewport and the bottom bar.
 * A new `source` starts fitted again.
 */
export function useImageZoom(source: string | undefined) {
  // The node, for effects to scroll; the state, to re-run them when it is replaced.
  const node = useRef<HTMLDivElement | null>(null)
  const image = useRef<HTMLImageElement>(null)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const anchor = useRef<{ point: Point; scale: number; left: number; top: number } | null>(null)
  /** Where the image was drawn before a zoom that eases into place. */
  const from = useRef<DOMRect | null>(null)
  const [shown, setShown] = useState(source)
  const [size, setSize] = useState(NONE)
  const [view, setView] = useState(NONE)
  const [zoom, setZoom] = useState<number | null>(null)

  if (source !== shown) {
    setShown(source)
    setSize(NONE)
    setZoom(null)
  }
  const fit = imageFitScale(size.width, size.height, view.width, view.height)
  const scale = zoom === null ? fit : imageZoomScale(zoom, fit)
  const enlarged = scale > fit + FIT_SLACK

  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    node.current = element
    setViewport(element)
  }, [])

  useEffect(() => {
    const element = node.current

    if (!element) return
    const measure = () => setView({ width: element.clientWidth, height: element.clientHeight })
    const observer = new ResizeObserver(measure)

    observer.observe(element)

    return () => observer.disconnect()
  }, [viewport])

  // Before paint, so the zoomed image never shows a frame at the old scroll position.
  useLayoutEffect(() => {
    const element = node.current
    const previous = anchor.current
    const before = from.current

    anchor.current = null
    from.current = null
    if (!element) return
    if (previous) {
      element.scrollLeft = zoomScrollOffset(
        size.width * previous.scale,
        size.width * scale,
        element.clientWidth,
        previous.left,
        previous.point.x,
      )
      element.scrollTop = zoomScrollOffset(
        size.height * previous.scale,
        size.height * scale,
        element.clientHeight,
        previous.top,
        previous.point.y,
      )
    } else if (zoom === null) element.scrollTo(0, 0)
    if (before && image.current) settleZoom(image.current, before)
  }, [viewport, scale, size.width, size.height, zoom])

  /** Zoom to `value` (null: Fit) around `point`, by default the centre; `ease` animates it. */
  const changeZoom = useCallback(
    (value: number | null, point?: Point, ease = false) => {
      const element = node.current
      const next = keptZoom(value, fit)

      if (next === zoom) return
      anchor.current =
        next === null || !element
          ? null
          : {
              point: point ?? { x: element.clientWidth / 2, y: element.clientHeight / 2 },
              scale,
              left: element.scrollLeft,
              top: element.scrollTop,
            }
      from.current =
        ease && !reducedMotion() ? (image.current?.getBoundingClientRect() ?? null) : null
      setZoom(next)
    },
    [scale, fit, zoom],
  )

  /** A click, Enter or Space: Fit ↔ zoomed in, toward `point`. */
  const toggleZoom = (point?: Point) =>
    changeZoom(enlarged ? null : clickZoomScale(fit), point, true)

  // Ctrl/⌘ + wheel, and a trackpad pinch, zoom toward the pointer once per frame.
  useEffect(() => {
    const element = node.current

    if (!element) return
    let frame = 0
    let factor = 1
    let point: Point = { x: 0, y: 0 }
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const bounds = element.getBoundingClientRect()

      factor *= wheelZoomFactor(event.deltaY)
      point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
      frame ||= requestAnimationFrame(() => {
        frame = 0
        changeZoom(scale * factor, point)
        factor = 1
      })
    }

    element.addEventListener('wheel', wheel, { passive: false })

    return () => {
      element.removeEventListener('wheel', wheel)
      cancelAnimationFrame(frame)
    }
  }, [viewport, changeZoom, scale])

  /** One step in or out, or back to Fit, eased. */
  const stepZoom = (step: PageZoomStep) => {
    const factor = step === 'in' ? 1.5 : 1 / 1.5

    changeZoom(step === 'reset' ? null : scale * factor, undefined, true)
  }

  /**
   * The viewer's keys, handled by its dialog: `⌘/Ctrl` with `+ = - 0`, the same keys bare, `1` for
   * actual size, Enter or Space (except on a button) for Fit, and arrows to pan while zoomed in.
   * True when used.
   */
  const handleKey = (event: KeyboardEvent) => {
    if (event.altKey) return false
    if (event.key === '+' || event.key === '=') stepZoom('in')
    else if (event.key === '-') stepZoom('out')
    else if (event.key === '0') stepZoom('reset')
    else if (event.metaKey || event.ctrlKey) return false
    else if (event.key === '1') changeZoom(1, undefined, true)
    // A focused button keeps its own Enter and Space.
    else if (
      (event.key === 'Enter' || event.key === ' ') &&
      !(event.target as Element).closest('button')
    )
      toggleZoom()
    else if (enlarged && event.key in PAN)
      node.current?.scrollBy(PAN[event.key].x, PAN[event.key].y)
    else return false

    return true
  }

  return {
    attachViewport,
    viewport,
    image,
    size,
    setSize,
    view,
    fit,
    scale,
    enlarged,
    changeZoom,
    toggleZoom,
    stepZoom,
    handleKey,
  }
}
