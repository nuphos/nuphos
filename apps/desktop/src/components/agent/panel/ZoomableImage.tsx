import { useLayoutEffect, useRef } from 'react'

import { t } from '../../../i18n'

import { findThumbnail, flyImage } from './imageFlight'

import type { ImageZoom } from './useImageZoom'

type Point = { x: number; y: number }

/** How far a press may move and still count as a click rather than a pan. */
const CLICK_SLOP = 4

/** The viewer's still image: fitted, zoomed and panned through `zoom`, which the bottom bar shares. */
export function ZoomableImage({
  url,
  fileName,
  zoom,
  open,
  enter,
  opener,
  onLanded,
  onDismiss,
}: {
  url: string
  fileName: string
  zoom: ImageZoom
  /** False while the viewer fades out: the image shrinks back into its thumbnail. */
  open: boolean
  /** The image the viewer opened on, which grows out of its thumbnail once loaded. */
  enter: boolean
  /** What was focused when the viewer opened, to tell its thumbnail from copies of it. */
  opener: Element | null
  /** The opening image has grown into place, faded in, or failed to load. */
  onLanded: () => void
  onDismiss: () => void
}) {
  const pointers = useRef(new Map<number, Point>())
  const dragStart = useRef<Point | null>(null)
  const dragged = useRef(false)
  const flight = useRef<Animation | null>(null)
  const entered = useRef(false)
  const leaving = useRef(false)
  const { image, size, view, scale, enlarged, changeZoom, viewport, attachViewport } = zoom
  const ready = size.width > 0 && view.width > 0

  useLayoutEffect(() => {
    const img = image.current

    if (!ready || !img || entered.current) return
    entered.current = true
    if (!enter) return
    const thumb = findThumbnail(url, img.closest('[role="dialog"]'), opener)
    const animation = flyImage(img, viewport, thumb, 'in')

    flight.current = animation
    // Only a grow keeps the bar away; a plain fade lets it show at once.
    if (!animation || !thumb) onLanded()
    else {
      animation.addEventListener('finish', onLanded)
      animation.addEventListener('cancel', onLanded)
    }
  }, [ready, enter, url, viewport, opener, image, onLanded])

  useLayoutEffect(() => {
    const img = image.current

    if (open) {
      // Reopened before the fade-out ended: back to full size.
      if (leaving.current) flight.current?.cancel()
      leaving.current = false

      return
    }
    if (leaving.current || !ready || !img) return
    leaving.current = true
    flight.current?.cancel()
    const thumb = enlarged ? null : findThumbnail(url, img.closest('[role="dialog"]'), opener)

    flight.current = flyImage(img, viewport, thumb, 'out')
  }, [open, ready, enlarged, url, viewport, opener, image])

  const release = (id: number) => {
    pointers.current.delete(id)
  }

  return (
    <div
      ref={attachViewport}
      role="region"
      aria-label={t('Image viewport')}
      tabIndex={0}
      className="h-full w-full overflow-auto overscroll-contain outline-none focus-visible:ring-1 focus-visible:ring-line-focus group-data-[ending-style]/viewer:ring-0"
      style={{ touchAction: 'none', cursor: enlarged ? 'zoom-out' : 'zoom-in' }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && zoom.handleViewportKey(event))
          event.preventDefault()
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        if (!pointers.current.size) {
          dragStart.current = { x: event.clientX, y: event.clientY }
          dragged.current = false
        }
        if (enlarged || event.pointerType === 'touch') {
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
        }
        event.currentTarget.focus()
      }}
      onPointerMove={(event) => {
        const previous = pointers.current.get(event.pointerId)

        if (!previous) return
        const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1]
        const next = { x: event.clientX, y: event.clientY }

        if (
          other ||
          (dragStart.current &&
            Math.hypot(next.x - dragStart.current.x, next.y - dragStart.current.y) > CLICK_SLOP)
        ) {
          dragged.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
        }

        if (other) {
          const oldDistance = Math.hypot(previous.x - other.x, previous.y - other.y)
          const distance = Math.hypot(next.x - other.x, next.y - other.y)
          const bounds = event.currentTarget.getBoundingClientRect()

          if (oldDistance > 0)
            changeZoom((scale * distance) / oldDistance, {
              x: (next.x + other.x) / 2 - bounds.left,
              y: (next.y + other.y) / 2 - bounds.top,
            })
        } else if (enlarged) {
          event.currentTarget.scrollLeft -= next.x - previous.x
          event.currentTarget.scrollTop -= next.y - previous.y
        }
        pointers.current.set(event.pointerId, next)
      }}
      onPointerUp={(event) => release(event.pointerId)}
      onPointerCancel={(event) => release(event.pointerId)}
      onLostPointerCapture={(event) => release(event.pointerId)}
    >
      <div
        className="grid place-items-center"
        onClick={(event) => {
          if (dragged.current) return
          if (event.target === event.currentTarget) onDismiss()
          else if (event.target instanceof HTMLImageElement && viewport) {
            const bounds = viewport.getBoundingClientRect()

            zoom.toggleZoom({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
          }
        }}
        style={{
          width: Math.max(view.width, size.width * scale),
          height: Math.max(view.height, size.height * scale),
        }}
      >
        <img
          ref={image}
          src={url}
          alt={fileName}
          draggable={false}
          onError={onLanded}
          onLoad={(event) =>
            zoom.setSize({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          className="max-w-none rounded-lg shadow-2xl"
          style={{
            width: size.width * scale || undefined,
            height: size.height * scale || undefined,
            visibility: size.width ? 'visible' : 'hidden',
          }}
        />
      </div>
    </div>
  )
}
