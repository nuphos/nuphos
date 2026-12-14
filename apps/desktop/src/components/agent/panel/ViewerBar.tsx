import clsx from 'clsx'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Minus,
  PanelRight,
  Plus,
  TextCursorInput,
  X,
} from 'lucide-react'

import { t } from '../../../i18n'
import { Button } from '../../ui/button'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../../ui/menu'
import { toast } from '../../ui/toast'

import { MAX_ZOOM, zoomPresets } from './imageZoom'
import { KIND_ICON } from './viewerItems'

import type { ImageZoom } from './useImageZoom'
import type { ViewerItem } from './viewerItems'

const ICON_BUTTON = 'h-7 w-7 rounded-md disabled:bg-transparent disabled:opacity-40'
const TRIGGER =
  'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-secondary outline-none transition-colors hover:bg-state-hover hover:text-primary focus-visible:ring-2 focus-visible:ring-line-focus data-[popup-open]:bg-state-selected data-[popup-open]:text-primary motion-reduce:transition-none'
// Menus opened from the viewer must sit above it, not on the usual floating layer.
const MENU = { side: 'top', sideOffset: 10, positionerClassName: 'z-lightbox' } as const
// The arrows, the file name and the zoom come and go together. A 528px window (the bar's
// dock is as wide) fits a group's whole row with part of the name. Narrower, the bar keeps
// only its buttons, which fit even the narrowest window page zoom allows (900px at 500%).
const WIDE = 'hidden @[528px]:flex'

function Divider() {
  return <span aria-hidden className="h-5 w-px flex-shrink-0 bg-line-control" />
}

function copyName(name: string) {
  navigator.clipboard
    .writeText(name)
    .then(() => toast.success(t('Copied')))
    .catch(() => toast.error(t('Copy failed')))
}

/** The file name, with a menu to pick another file of the group, copy or download. */
function FileMenu({
  items,
  index,
  onSelect,
  onCopy,
  onDownload,
}: {
  items: readonly ViewerItem[]
  index: number
  onSelect: (index: number) => void
  onCopy?: () => void
  onDownload?: () => void
}) {
  const count = items.length
  const name = items.at(index)?.fileName ?? ''

  return (
    <Menu>
      <MenuTrigger className={clsx(TRIGGER, 'min-w-0 max-w-full')} title={t('File options')}>
        <span className="truncate text-main">{name}</span>
        {count > 1 && (
          <span className="flex-shrink-0 tabular-nums text-tertiary">
            {index + 1}/{count}
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-tertiary" />
      </MenuTrigger>
      <MenuContent {...MENU} className="min-w-56 max-w-[min(450px,calc(100vw_-_10px))]">
        {count > 1 && (
          <>
            {items.map((item, n) => {
              const Icon = KIND_ICON[item.kind]

              return (
                <MenuItem
                  key={`${String(n)}:${item.fileName}`}
                  icon={<Icon className="h-3.5 w-3.5" />}
                  selected={n === index}
                  onClick={() => onSelect(n)}
                >
                  <span className="block truncate">{item.fileName}</span>
                </MenuItem>
              )
            })}
            <MenuSeparator />
          </>
        )}
        {onCopy && (
          <MenuItem icon={<Copy className="h-3.5 w-3.5" />} onClick={onCopy}>
            {t('Copy image')}
          </MenuItem>
        )}
        {onDownload && (
          <MenuItem icon={<Download className="h-3.5 w-3.5" />} onClick={onDownload}>
            {t('Download')}
          </MenuItem>
        )}
        <MenuItem icon={<TextCursorInput className="h-3.5 w-3.5" />} onClick={() => copyName(name)}>
          {t('Copy file name')}
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** Zoom out and in, and the % menu with Fit and fixed steps. */
function ZoomControls({ zoom }: { zoom: ImageZoom }) {
  const percent = Math.round(zoom.scale * 100)

  return (
    <div role="group" aria-label={t('Image zoom')} className="flex items-center gap-px">
      <Button
        variant="ghost"
        size="icon-sm"
        className={ICON_BUTTON}
        disabled={!zoom.enlarged}
        aria-label={t('Zoom out')}
        title={t('Zoom out (−)')}
        onClick={() => zoom.changeZoom(zoom.scale / 1.5)}
      >
        <Minus className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className={ICON_BUTTON}
        disabled={zoom.scale >= MAX_ZOOM}
        aria-label={t('Zoom in')}
        title={t('Zoom in (+)')}
        onClick={() => zoom.changeZoom(zoom.scale * 1.5)}
      >
        <Plus className="h-4 w-4" />
      </Button>
      <Menu>
        <MenuTrigger
          className={clsx(TRIGGER, 'w-[4.75rem] justify-between tabular-nums')}
          title={t('Zoom level')}
        >
          {percent}%
          <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-tertiary" />
        </MenuTrigger>
        <MenuContent {...MENU} align="center" className="min-w-40">
          <MenuItem hint="0" selected={!zoom.enlarged} onClick={() => zoom.changeZoom(null)}>
            {t('Zoom to fit')}
          </MenuItem>
          <MenuSeparator />
          {zoomPresets(zoom.fit).map((preset) => (
            <MenuItem
              key={preset}
              hint={preset === 1 ? '1' : undefined}
              selected={Math.abs(zoom.scale - preset) < 0.005}
              onClick={() => zoom.changeZoom(preset)}
            >
              {preset * 100}%
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  )
}

/**
 * Every viewer control in one bar under the image, so the pointer barely moves
 * between them. It stays dark in either theme. In a narrow window it drops the
 * arrows, the file name and the zoom at once and keeps the buttons, Close among
 * them. A single item has no arrows.
 */
export function ViewerBar({
  items,
  index,
  onSelect,
  zoom,
  onCopy,
  onDownload,
  details,
  onDetailsChange,
  onClose,
}: {
  items: readonly ViewerItem[]
  index: number
  onSelect: (index: number) => void
  /** Only a still image zooms. */
  zoom?: ImageZoom
  onCopy?: () => void
  onDownload?: () => void
  details: boolean
  onDetailsChange: (open: boolean) => void
  onClose: () => void
}) {
  const count = items.length
  const step = (delta: number) => onSelect((index + delta + count) % count)

  return (
    <div
      role="group"
      aria-label={t('Viewer controls')}
      className="theme-dark flex w-fit items-center gap-2 rounded-[10px] border border-line-control bg-elevated p-1 text-secondary shadow-2xl @[528px]:w-[min(600px,calc(100cqw_-_2rem))]"
    >
      {count > 1 && (
        <div className={clsx(WIDE, 'flex-shrink-0 items-center gap-2')}>
          <div className="flex items-center gap-px">
            <Button
              variant="ghost"
              size="icon-sm"
              className={ICON_BUTTON}
              aria-label={t('Previous image')}
              title={t('Previous image')}
              onClick={() => step(-1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className={ICON_BUTTON}
              aria-label={t('Next image')}
              title={t('Next image')}
              onClick={() => step(1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <Divider />
        </div>
      )}
      <div className={clsx(WIDE, 'min-w-0 flex-1')}>
        <div className="min-w-0">
          <FileMenu
            items={items}
            index={index}
            onSelect={onSelect}
            onCopy={onCopy}
            onDownload={onDownload}
          />
        </div>
      </div>
      {zoom && (
        <div className={clsx(WIDE, 'flex-shrink-0 items-center gap-2')}>
          <ZoomControls zoom={zoom} />
          <Divider />
        </div>
      )}
      <div className="flex flex-shrink-0 items-center gap-px">
        {onCopy && (
          <Button
            variant="ghost"
            size="icon-sm"
            className={ICON_BUTTON}
            aria-label={t('Copy image')}
            title={t('Copy image')}
            onClick={onCopy}
          >
            <Copy className="h-4 w-4" />
          </Button>
        )}
        {onDownload && (
          <Button
            variant="ghost"
            size="icon-sm"
            className={ICON_BUTTON}
            aria-label={t('Download')}
            title={t('Download')}
            onClick={onDownload}
          >
            <Download className="h-4 w-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className={clsx(ICON_BUTTON, details && 'bg-state-selected text-primary')}
          aria-label={t('Details')}
          aria-pressed={details}
          title={t('Details')}
          onClick={() => onDetailsChange(!details)}
        >
          <PanelRight className="h-4 w-4" />
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className={clsx(ICON_BUTTON, 'flex-shrink-0')}
        aria-label={t('Close preview')}
        title={t('Close preview')}
        onClick={onClose}
      >
        <X className="h-4 w-4" />
      </Button>
    </div>
  )
}
