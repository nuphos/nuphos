import clsx from 'clsx'
import { Image as ImageIcon, FileSearch, X } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { t } from '../../../i18n'
import { renderMentionChip } from '../../../lib/atlasLinkMention'
import { UiIcon } from '../../ui/ui-icon'

import { fileNameFromPath } from './textUtils'
import { MEDIA_BOX } from './transferDownloads'

export function AtlasMentionInline({
  url,
  onOpen,
}: {
  url: string
  onOpen?: (href: string) => boolean
}) {
  const hostRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const host = hostRef.current

    if (!host) return
    const chip = renderMentionChip(url)

    if (onOpen) {
      chip.style.cursor = 'pointer'
      chip.setAttribute('role', 'link')
      chip.tabIndex = 0
      const open = () => onOpen(url)

      chip.addEventListener('click', open)
      chip.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') open()
      })
    }
    host.appendChild(chip)

    return () => {
      if (chip.parentNode === host) host.removeChild(chip)
    }
  }, [url, onOpen])

  return <span ref={hostRef} />
}

const THUMB_SIZE = { sm: 'h-12 w-12', md: MEDIA_BOX } as const

// Shared thumbnail for image attachments — used both in the composer (with a
// remove button) and in sent messages. Clicking calls `onOpen`; the caller owns
// the ImageLightbox so one preview can step through the whole group.
export function ImageAttachmentThumb({
  url,
  fileName,
  onRemove,
  onOpen,
  size = 'sm',
  onError,
  badge,
  transfer,
}: {
  url?: string
  fileName: string
  /** Corner label, e.g. the composer's `#2` for an inline image reference. */
  badge?: string
  onRemove?: () => void
  onOpen?: () => void
  /** `md` is the shared media preview box. */
  size?: keyof typeof THUMB_SIZE
  transfer?: { groupId: string; id: string; contentType?: string | null }
  onError?: () => void
}) {
  return (
    // Outer wrapper is not clipped so the remove badge can straddle the corner.
    <div className={clsx('relative flex-shrink-0', THUMB_SIZE[size])} title={fileName}>
      <div className="h-full w-full overflow-hidden rounded-lg border border-line-control bg-surface-sheet">
        {url ? (
          <button
            type="button"
            onClick={onOpen}
            data-transfer-group-id={transfer?.groupId}
            data-transfer-file-id={transfer?.id}
            data-transfer-content-type={transfer?.contentType ?? undefined}
            className="block h-full w-full cursor-zoom-in outline-none"
          >
            <img
              src={url}
              alt={fileName}
              onError={onError}
              className="h-full w-full object-cover"
            />
          </button>
        ) : (
          <div className="flex h-full w-full items-center justify-center text-tertiary">
            <UiIcon size={14} icon={ImageIcon} className="h-3.5 w-3.5" />
          </div>
        )}
      </div>
      {badge && (
        <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-surface-raised px-1 text-[10px] font-medium leading-4 text-main tabular-nums">
          {badge}
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-main bg-elevated text-secondary shadow-sm hover:text-main"
          title={t('Remove image')}
          aria-label={t('Remove image {name}', { name: fileName })}
        >
          <X className="h-2.5 w-2.5" strokeWidth={2.5} />
        </button>
      )}
    </div>
  )
}

export function LocalFileChip({ path }: { path: string }) {
  return (
    <div
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line-control bg-state-selected px-2 py-1 text-[12.5px] text-secondary"
      title={path}
    >
      <FileSearch className="w-3 h-3 flex-shrink-0 text-tertiary" strokeWidth={2} />
      <span className="truncate">{fileNameFromPath(path)}</span>
    </div>
  )
}
