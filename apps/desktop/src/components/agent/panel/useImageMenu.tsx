import { Copy, Download } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../../i18n'
import { ContextMenu } from '../../ContextMenu'

import type { ContextMenuItem } from '../../ContextMenu'
import type { MouseEvent } from 'react'

/** The right-click menu on the opened image: the bar's Copy and Download, where the pointer is. */
export function useImageMenu(
  index: number,
  {
    open,
    still,
    onCopy,
    onDownload,
  }: {
    open: boolean
    still: boolean
    onCopy?: (i: number) => void
    onDownload?: (i: number) => void
  },
) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const [wasOpen, setWasOpen] = useState(open)
  const items: ContextMenuItem[] = []

  if (still && onCopy)
    items.push({ key: 'copy', label: t('Copy image'), icon: Copy, onSelect: () => onCopy(index) })
  if (onDownload)
    items.push({
      key: 'download',
      label: t('Download'),
      icon: Download,
      onSelect: () => onDownload(index),
    })

  // The viewer stays mounted while closed; a menu left open must not return at its old spot.
  if (wasOpen !== open) {
    setWasOpen(open)
    if (!open) setAt(null)
  }

  return {
    onContextMenu: (event: MouseEvent) => {
      if (!items.length || !(event.target instanceof HTMLImageElement)) return
      event.preventDefault()
      setAt({ x: event.clientX, y: event.clientY })
    },
    menu: open && at && items.length > 0 && (
      <ContextMenu
        x={at.x}
        y={at.y}
        items={items}
        // The viewer sits on `z-lightbox`; the default menu layer would open behind it.
        positionerClassName="z-lightbox"
        onClose={() => setAt(null)}
      />
    ),
  }
}
