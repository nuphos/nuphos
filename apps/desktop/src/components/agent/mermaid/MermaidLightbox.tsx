import { Dialog } from '@base-ui/react/dialog'
import clsx from 'clsx'
import { Check, Copy, Minus, Plus, X } from 'lucide-react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { t } from '../../../i18n'
import { historyShortcut } from '../../../lib/historyShortcut'
import { isMac } from '../../../lib/platform'
import { Button } from '../../ui/button'
import { toast } from '../../ui/toast'
import { ToastPortalTarget } from '../../ui/toastPortalTarget'
import { MAX_ZOOM } from '../panel/imageZoom'
import { useImageZoom } from '../panel/useImageZoom'
import { useClaimPageZoomKeys } from '../panel/useViewerVisit'

import { scopeSvgIds } from './mermaidRender'

import type { ImageZoom } from '../panel/useImageZoom'
import type { MermaidDiagram, MermaidTheme } from './mermaidRender'
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'

const CLICK_SLOP = 4
const BACK_BUTTON = 3
const ICON_BUTTON = 'h-7 w-7 rounded-md disabled:bg-transparent disabled:opacity-40'
const PERCENT_BUTTON =
  'inline-flex h-7 min-w-[3.75rem] items-center justify-center rounded-md px-2 text-[13px] tabular-nums text-secondary outline-none transition-colors hover:bg-state-hover hover:text-primary focus-visible:ring-1 focus-visible:ring-line-focus motion-reduce:transition-none'

type BarProps = { zoom: ImageZoom; copied: boolean; onCopy: () => void; onClose: () => void }

function DiagramBar({ zoom, copied, onCopy, onClose }: BarProps) {
  const { scale, enlarged, stepZoom } = zoom

  return (
    <div
      role="group"
      aria-label={t('Viewer controls')}
      className="theme-dark flex w-fit items-center gap-2 rounded-[10px] border border-line-control bg-elevated p-1 text-secondary shadow-2xl"
    >
      <div className="flex items-center gap-px">
        <Button
          variant="ghost"
          size="icon-sm"
          className={ICON_BUTTON}
          disabled={!enlarged}
          aria-label={t('Zoom out')}
          title={t('Zoom out (−)')}
          onClick={() => stepZoom('out')}
        >
          <Minus className="h-4 w-4" />
        </Button>
        <button
          type="button"
          className={PERCENT_BUTTON}
          aria-label={t('Zoom to fit')}
          title={t('Reset zoom')}
          onClick={() => stepZoom('reset')}
        >
          {Math.round(scale * 100)}%
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          className={ICON_BUTTON}
          disabled={scale >= MAX_ZOOM}
          aria-label={t('Zoom in')}
          title={t('Zoom in (+)')}
          onClick={() => stepZoom('in')}
        >
          <Plus className="h-4 w-4" />
        </Button>
      </div>
      <span aria-hidden className="h-5 w-px flex-shrink-0 bg-line-control" />
      <div className="flex items-center gap-px">
        <Button
          variant="ghost"
          size="icon-sm"
          className={ICON_BUTTON}
          aria-label={t('Copy source')}
          title={t('Copy source')}
          onClick={onCopy}
        >
          {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className={ICON_BUTTON}
          aria-label={t('Close preview')}
          title={t('Close preview')}
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

type ViewportProps = {
  diagram: MermaidDiagram
  svg: string
  theme: MermaidTheme
  zoom: ImageZoom
  onClose: () => void
}

function DiagramViewport({ diagram, svg, theme, zoom, onClose }: ViewportProps) {
  const { size, view, scale, enlarged, attachViewport } = zoom
  const [dragging, setDragging] = useState(false)
  const dragOrigin = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const dragged = useRef(false)

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    dragOrigin.current = {
      x: event.clientX,
      y: event.clientY,
      left: event.currentTarget.scrollLeft,
      top: event.currentTarget.scrollTop,
    }
    dragged.current = false
  }

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragOrigin.current

    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y

    if (!dragged.current && Math.hypot(dx, dy) > CLICK_SLOP) {
      dragged.current = true
      setDragging(true)
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    if (!dragged.current) return
    event.currentTarget.scrollLeft = start.left - dx
    event.currentTarget.scrollTop = start.top - dy
  }

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (dragOrigin.current && event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    dragOrigin.current = null
    setDragging(false)
  }

  const cardPad = Math.round(24 * scale)
  const canvasWidth = (diagram.width + 48) * scale
  const canvasHeight = (diagram.height + 48) * scale

  return (
    <div
      ref={attachViewport}
      data-testid="mermaid-lightbox-viewport"
      // Keeps Chromium from making the scroller a tab stop of its own once its content overflows.
      tabIndex={-1}
      // Fit has nothing to scroll, and a scrollbar there would shrink the size Fit is measured from.
      className={clsx(
        'h-full w-full overscroll-contain outline-none',
        enlarged ? 'overflow-auto' : 'overflow-hidden',
      )}
      style={{ touchAction: 'none', cursor: dragging ? 'grabbing' : 'grab' }}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={() => {
        dragOrigin.current = null
        setDragging(false)
      }}
    >
      <div
        className="grid place-items-center"
        onClick={(event) => {
          if (!dragged.current && event.target === event.currentTarget) onClose()
        }}
        style={{
          minWidth: Math.max(view.width, size.width * scale),
          minHeight: Math.max(view.height, size.height * scale),
        }}
      >
        <div
          data-testid="mermaid-lightbox-canvas"
          className={clsx(
            'rounded-lg border border-line-control shadow-2xl [&_svg]:h-full [&_svg]:w-full [&_svg]:!max-w-none',
            theme === 'light' ? 'bg-white' : 'bg-surface-sheet',
          )}
          style={{ width: canvasWidth, height: canvasHeight, padding: cardPad }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>
    </div>
  )
}

type LightboxProps = {
  diagram: MermaidDiagram
  source: string
  theme: MermaidTheme
  idSuffix: string
  onClose: () => void
}

export function MermaidLightbox({ diagram, source, theme, idSuffix, onClose }: LightboxProps) {
  const setToastTarget = useContext(ToastPortalTarget)
  // Focus rests on the dialog, so no ring frames the diagram however the viewer opened.
  const popup = useRef<HTMLDivElement | null>(null)
  const attachPopup = useCallback(
    (element: HTMLDivElement | null) => {
      popup.current = element
      setToastTarget?.(element)
    },
    [setToastTarget],
  )
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | undefined>(undefined)

  const scopedSvg = useMemo(() => scopeSvgIds(diagram.svg, idSuffix), [diagram.svg, idSuffix])
  const zoom = useImageZoom(`${theme}:${String(diagram.svg.length)}:${source}`)
  const { setSize, stepZoom, handleKey } = zoom

  useEffect(() => {
    setSize({ width: diagram.width + 96, height: diagram.height + 96 })
  }, [diagram.width, diagram.height, setSize])

  useEffect(() => () => window.clearTimeout(copyTimer.current), [])

  useClaimPageZoomKeys(true, stepZoom)

  const dismissOnEmpty = (event: MouseEvent) => {
    if (event.target === event.currentTarget) onClose()
  }

  const handlePopupKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
    if (historyShortcut(event, isMac) === -1) {
      event.preventDefault()
      onClose()

      return
    }
    if (handleKey(event)) event.preventDefault()
  }

  const handleCopy = () => {
    navigator.clipboard
      .writeText(source)
      .then(() => {
        setCopied(true)
        toast.success(t('Copied'))
        window.clearTimeout(copyTimer.current)
        copyTimer.current = window.setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => toast.error(t('Copy failed')))
  }

  return (
    <Dialog.Root open onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-lightbox bg-[var(--viewer-scrim)] opacity-100 backdrop-blur-[4px] transition-opacity duration-100 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none" />
        <Dialog.Popup
          aria-label={t('Mermaid diagram')}
          data-testid="mermaid-lightbox"
          ref={attachPopup}
          initialFocus={popup}
          onKeyDown={handlePopupKey}
          onMouseDown={(event) => event.button === BACK_BUTTON && event.preventDefault()}
          onMouseUp={(event) => {
            if (event.button === BACK_BUTTON) {
              event.preventDefault()
              onClose()
            }
          }}
          onClick={(event) => {
            event.stopPropagation()
            dismissOnEmpty(event)
          }}
          className="titlebar-no-drag fixed inset-0 z-lightbox flex flex-col outline-none transition-opacity duration-100 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none"
        >
          <div className="flex min-h-0 flex-1 items-center justify-center px-4 pt-10">
            <DiagramViewport
              diagram={diagram}
              svg={scopedSvg}
              theme={theme}
              zoom={zoom}
              onClose={onClose}
            />
          </div>
          <div className="flex justify-center pb-4 pt-4" onClick={dismissOnEmpty}>
            <DiagramBar zoom={zoom} copied={copied} onCopy={handleCopy} onClose={onClose} />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
