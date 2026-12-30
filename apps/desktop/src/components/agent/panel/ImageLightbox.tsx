import { Dialog } from '@base-ui/react/dialog'
import clsx from 'clsx'
import { useCallback, useContext, useRef, useState } from 'react'

import { historyShortcut } from '../../../lib/historyShortcut'
import { isMac } from '../../../lib/platform'
import { ToastPortalTarget } from '../../ui/toastPortalTarget'

import { PdfFrame } from './MediaPreview'
import { useImageMenu } from './useImageMenu'
import { useImageZoom } from './useImageZoom'
import { useClaimPageZoomKeys, useGrowing, useViewerVisit } from './useViewerVisit'
import { ViewerBar } from './ViewerBar'
import { ViewerDetails } from './ViewerDetails'
import { viewerItem } from './viewerItems'
import { SideArrows } from './ViewerSideControls'
import { ZoomableImage } from './ZoomableImage'

import type { ImageZoom } from './useImageZoom'
import type { Visit } from './useViewerVisit'
import type { LightboxImage } from './viewerItems'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'

const STEP_KEYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 }
/** `MouseEvent.button` of a mouse's Back button. */
const BACK_BUTTON = 3

/** The blur and scrim: in with the grow, and gone at once when the image shrinks back. */
function ViewerBackdrop({ growing }: { growing: boolean }) {
  return (
    <Dialog.Backdrop
      className={clsx(
        'fixed inset-0 z-lightbox bg-[var(--viewer-scrim)] opacity-100 backdrop-blur-[4px] transition-opacity ease-[cubic-bezier(0.25,1,0.5,1)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 data-[ending-style]:duration-0 motion-reduce:transition-none',
        growing ? 'duration-100' : 'duration-[50ms]',
      )}
    />
  )
}

/** Holds the bar 16px above the bottom; its width is the bar's container. */
function BarDock({
  hidden,
  onClick,
  children,
}: {
  /** Faded and inert, while the image grows in or shrinks away. */
  hidden: boolean
  onClick: (event: MouseEvent) => void
  children: ReactNode
}) {
  return (
    <div
      inert={hidden}
      className={clsx(
        'flex justify-center pb-4 pt-4 transition-opacity duration-150 @container motion-reduce:transition-none',
        hidden && 'opacity-0',
      )}
      onClick={onClick}
    >
      {children}
    </div>
  )
}

function stillOf(image: LightboxImage | undefined) {
  return image && 'url' in image && !image.video && !image.audio ? image : undefined
}

/** How far an unmodified arrow key steps through a group of `count`. */
function stepOf(event: KeyboardEvent, count: number) {
  if (count < 2 || event.metaKey || event.ctrlKey || event.altKey) return 0

  return STEP_KEYS[event.key] ?? 0
}

function ViewerMedia({
  image,
  zoom,
  visit,
  enter,
  onLanded,
  onClose,
}: {
  image: LightboxImage
  zoom: ImageZoom
  visit: Visit
  enter: boolean
  onLanded: () => void
  onClose: () => void
}) {
  if ('pdf' in image)
    return (
      <PdfFrame
        key={`${image.pdf.groupId}:${image.pdf.fileId}`}
        source={image.pdf}
        name={image.fileName}
      />
    )
  if (image.video)
    return (
      <video
        key={image.url}
        src={image.url}
        controls
        autoPlay
        className="max-h-full max-w-full rounded-lg bg-black shadow-2xl"
      />
    )
  if (image.audio)
    return <audio key={image.url} src={image.url} controls autoPlay className="w-full max-w-md" />

  return (
    <ZoomableImage
      key={`${String(visit.id)}:${image.url}`}
      url={image.url}
      fileName={image.fileName}
      zoom={zoom}
      open={visit.open}
      enter={enter}
      opener={visit.from}
      onLanded={onLanded}
      onDismiss={onClose}
    />
  )
}

// Full-size preview of one group of images, every control in one bar under it
// (Base UI Dialog: Esc, focus trap). The image grows out of its thumbnail over a
// blurred scrim and shrinks back on close; the bar stays faded and inert while it
// moves. ← and → step through the group, and Back closes it like Esc. Open it by
// setting `index`, close by setting null.
export function ImageLightbox({
  images,
  index,
  onIndexChange,
  onDownload,
  onCopy,
}: {
  images: readonly LightboxImage[]
  index: number | null
  onIndexChange: (index: number | null) => void
  onDownload?: (index: number) => void
  onCopy?: (index: number) => void
}) {
  const { shown, visit } = useViewerVisit(index)
  const [details, setDetails] = useState(false)
  const setToastTarget = useContext(ToastPortalTarget)
  // On a still image focus rests on the dialog, so no ring frames it however the viewer opened.
  const popup = useRef<HTMLDivElement | null>(null)
  const attachPopup = useCallback(
    (element: HTMLDivElement | null) => {
      popup.current = element
      setToastTarget?.(element)
    },
    [setToastTarget],
  )
  const count = images.length
  const i = Math.min(shown, count - 1)
  const image = images.at(i)
  const still = stillOf(image)
  const zoom = useImageZoom(still && `${String(visit.id)}:${still.url}`)
  const { growing, land } = useGrowing(visit, still !== undefined)
  const items = images.map(viewerItem)
  const close = () => onIndexChange(null)
  const imageMenu = useImageMenu(i, {
    open: index !== null,
    still: still !== undefined,
    onCopy,
    onDownload,
  })

  // ⌘/Ctrl with = − 0 zoom the image instead of the whole window while it shows.
  useClaimPageZoomKeys(index !== null && still !== undefined, zoom.stepZoom)

  const dismissOnEmpty = (event: MouseEvent) => {
    if (event.target === event.currentTarget) close()
  }
  const handleKey = (event: KeyboardEvent) => {
    if (historyShortcut(event, isMac) === -1) {
      close()

      return true
    }
    if (still && zoom.handleKey(event)) return true
    const delta = stepOf(event, count)

    if (!delta) return false
    onIndexChange((i + delta + count) % count)

    return true
  }

  return (
    <Dialog.Root
      open={index !== null && image !== undefined}
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <Dialog.Portal>
        <ViewerBackdrop growing={growing} />
        <Dialog.Popup
          aria-label={image?.fileName}
          ref={index === null ? undefined : attachPopup}
          // A video or audio file keeps the initial focus on its player, so Space pauses it.
          initialFocus={() => (still ? popup.current : true)}
          onKeyDown={(event) => {
            // Menus portal out of the popup, but React still bubbles their keys here.
            if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node))
              return
            if (handleKey(event)) event.preventDefault()
          }}
          onMouseDown={(event) => {
            if (event.button === BACK_BUTTON) event.preventDefault()
          }}
          onMouseUp={(event) => {
            if (event.button !== BACK_BUTTON) return
            event.preventDefault()
            close()
          }}
          // React bubbles portal events to the opener's ancestors, so no click in
          // here may reach an enclosing link.
          onClick={(event) => {
            event.stopPropagation()
            dismissOnEmpty(event)
          }}
          // The fade-out eases in and lasts as long as the shrink, so a closing image
          // lands in its thumbnail before the viewer unmounts.
          className="titlebar-no-drag fixed inset-0 z-lightbox flex flex-col outline-none transition-opacity duration-[50ms] ease-[cubic-bezier(0.25,1,0.5,1)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 data-[ending-style]:duration-[220ms] data-[ending-style]:ease-in motion-reduce:transition-none"
        >
          {image && (
            <>
              <div className="flex min-h-0 flex-1">
                <div
                  className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center px-4 pt-10"
                  onClick={dismissOnEmpty}
                  onContextMenu={imageMenu.onContextMenu}
                >
                  <ViewerMedia
                    image={image}
                    zoom={zoom}
                    visit={visit}
                    enter={growing}
                    onLanded={land}
                    onClose={close}
                  />
                  <SideArrows
                    count={count}
                    hidden={growing || !visit.open}
                    onStep={(delta) => onIndexChange((i + delta + count) % count)}
                  />
                </div>
                {details && (
                  <ViewerDetails
                    items={items}
                    index={i}
                    size={still ? zoom.size : undefined}
                    onSelect={onIndexChange}
                  />
                )}
              </div>
              <BarDock hidden={growing || !visit.open} onClick={dismissOnEmpty}>
                <ViewerBar
                  items={items}
                  index={i}
                  onSelect={onIndexChange}
                  zoom={still ? zoom : undefined}
                  onCopy={still && onCopy ? () => onCopy(i) : undefined}
                  onDownload={onDownload && (() => onDownload(i))}
                  details={details}
                  onDetailsChange={setDetails}
                  onClose={close}
                />
              </BarDock>
            </>
          )}
        </Dialog.Popup>
        {imageMenu.menu}
      </Dialog.Portal>
    </Dialog.Root>
  )
}
