import clsx from 'clsx'
import {
  File as FileIcon,
  Folder as FolderIcon,
  LoaderCircle,
  Play,
  RotateCw,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'

import { t } from '../../../i18n'
import { UiIcon } from '../../ui/ui-icon'

import { setAttachmentDragData } from './attachmentDrag'
import { formatDuration, nextRefNumber, refKind } from './attachmentRefs'
import { isImageAttachmentPath } from './attachments'
import { ImageLightbox } from './ImageLightbox'
import { ImageAttachmentThumb } from './messageInline'
import { fileNameFromPath } from './textUtils'

import type { useComposerPaste } from './useComposerPaste'
import type { ComposerState } from './useComposerState'

type Pastes = ReturnType<typeof useComposerPaste>

function PasteChip({ item, pastes }: { item: Pastes['items'][number]; pastes: Pastes }) {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 150)

    return () => window.clearTimeout(timer)
  }, [])
  const failed = item.status === 'failed'

  return (
    <div className="attachment-tile relative h-16 w-16 shrink-0 bg-surface-sunken">
      {failed ? (
        <button
          type="button"
          title={t('Could not attach files')}
          aria-label={t('Retry')}
          className="flex h-full w-full items-center justify-center text-danger"
          onClick={() => pastes.retry(item.id)}
        >
          <RotateCw size={16} />
        </button>
      ) : (
        <div
          role="status"
          aria-label={item.name}
          className="flex h-full w-full items-center justify-center text-secondary"
        >
          {slow && <LoaderCircle size={16} className="animate-spin" />}
        </div>
      )}
      <button
        type="button"
        aria-label={t('Remove file {name}', { name: item.name })}
        className="attachment-remove"
        onClick={() => pastes.remove(item.id)}
      >
        <X size={10} />
      </button>
    </div>
  )
}
function VideoTile({
  name,
  url,
  seconds,
  badge,
  onRemove,
}: {
  name: string
  url?: string
  seconds?: number
  badge: string
  onRemove: () => void
}) {
  return (
    <div className="relative h-16 w-16 shrink-0" title={name} role="group" aria-label={name}>
      <div className="attachment-tile relative h-full w-full overflow-hidden bg-[#2b3340]">
        {url && <img src={url} alt="" className="h-full w-full object-cover" />}
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white">
            <Play className="ml-0.5 h-3.5 w-3.5 fill-current" strokeWidth={2} />
          </span>
        </span>
        {seconds !== undefined && (
          <span className="attachment-duration">{formatDuration(seconds)}</span>
        )}
      </div>
      <span className="attachment-badge">{badge}</span>
      <button
        type="button"
        onClick={onRemove}
        className="attachment-remove"
        title={t('Remove file')}
        aria-label={t('Remove file {name}', { name })}
      >
        <X className="h-2.5 w-2.5" strokeWidth={2.5} />
      </button>
    </div>
  )
}

export function AttachmentChips({ state, pastes }: { state: ComposerState; pastes: Pastes }) {
  const { filePaths, folderPaths, imageThumbs, videoInfo } = state
  const [active, setActive] = useState<string | null>(null)
  // `kind:n` of each image and video, numbered as their chips are.
  const refs = new Map<string, string>()
  const counts = { image: 0, video: 0 }

  for (const path of filePaths) {
    const kind = refKind(path)

    if (kind) refs.set(path, `${kind}:${nextRefNumber(counts, kind)}`)
  }

  function onRemove(path: string) {
    pastes.cancelSend()
    state.removeAttachment(path)
  }
  const [preview, setPreview] = useState<number | null>(null)
  const previewable = filePaths.filter((p) => isImageAttachmentPath(p) && imageThumbs[p])
  const editor = state.ref

  // The chips live in the editor's DOM, outside React: paint their thumbnails,
  // and light each up together with its tile.
  useEffect(() => {
    for (const [path, key] of refs) {
      const [kind, n] = key.split(':')
      const chip = editor.current?.querySelector<HTMLElement>(
        `[data-media-ref="${kind}"][data-ref-n="${n}"]`,
      )
      const thumb = chip?.querySelector<HTMLElement>('.attachment-chip-thumb')
      const url = kind === 'video' ? videoInfo[path]?.url : imageThumbs[path]

      chip?.classList.toggle('attachment-active', key === active)
      if (thumb && url) {
        thumb.style.backgroundImage = `url("${url}")`
        if (kind === 'image') thumb.replaceChildren()
      }
    }
  })
  const hasFiles = filePaths.length > 0

  useEffect(() => {
    const el = editor.current

    if (!el || !hasFiles) return
    const keyAt = (target: EventTarget | null) => {
      const chip = (target as HTMLElement | null)?.closest<HTMLElement>('[data-media-ref]')

      return chip ? `${chip.dataset.mediaRef!}:${chip.dataset.refN!}` : null
    }
    const over = (e: MouseEvent) => setActive(keyAt(e.target))
    const leave = () => setActive(null)
    const click = (e: MouseEvent) => {
      const key = keyAt(e.target)
      const path = [...refs].find(([, k]) => k === key)?.[0]
      const index = path ? previewable.indexOf(path) : -1

      if (index >= 0) setPreview(index)
    }

    el.addEventListener('mouseover', over)
    el.addEventListener('mouseleave', leave)
    el.addEventListener('click', click)

    return () => {
      el.removeEventListener('mouseover', over)
      el.removeEventListener('mouseleave', leave)
      el.removeEventListener('click', click)
    }
  })

  if (!filePaths.length && !pastes.items.length) return null

  return (
    // Attachments sit on their own row above the input so they
    // lay out cleanly instead of crowding the bottom toolbar. Dragging one
    // (the thumbnail's image is draggable on its own) hands its path to
    // whichever chat it is dropped on.
    <div
      className="mb-2 flex flex-wrap items-center gap-2"
      onDragStart={(e) => {
        const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-attachment-path]')

        if (chip?.dataset.attachmentPath)
          setAttachmentDragData(e.dataTransfer, [chip.dataset.attachmentPath])
      }}
    >
      {filePaths.map((filePath) => {
        const isFolder = folderPaths.has(filePath)
        const isImage = isImageAttachmentPath(filePath)
        const removeAttachment = () => onRemove(filePath)

        const key = refs.get(filePath)

        if (isImage || key) {
          const info = videoInfo[filePath]

          return (
            <div
              key={filePath}
              data-attachment-path={filePath}
              className={clsx('relative', { 'attachment-active': key && key === active })}
              onMouseEnter={() => setActive(key ?? null)}
              onMouseLeave={() => setActive(null)}
            >
              {isImage ? (
                <ImageAttachmentThumb
                  url={imageThumbs[filePath]}
                  fileName={fileNameFromPath(filePath)}
                  badge={key?.split(':')[1]}
                  onRemove={removeAttachment}
                  onOpen={() => setPreview(previewable.indexOf(filePath))}
                />
              ) : (
                <VideoTile
                  name={fileNameFromPath(filePath)}
                  url={info?.url}
                  seconds={info?.duration}
                  badge={key!.split(':')[1]}
                  onRemove={removeAttachment}
                />
              )}
            </div>
          )
        }
        const name = fileNameFromPath(filePath)
        const typeLabel = (
          isFolder ? t('Folder') : name.includes('.') ? name.split('.').pop()! : t('File')
        ).toUpperCase()

        return (
          <div
            key={filePath}
            data-attachment-path={filePath}
            draggable
            // Canvas-coloured, so the chip still reads against the
            // composer now that the composer itself is the light surface.
            className="attachment-tile group relative flex h-16 w-[180px] items-center gap-2.5 bg-surface-sunken px-3"
          >
            <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-surface-sheet">
              <UiIcon
                size={14}
                icon={isFolder ? FolderIcon : FileIcon}
                className={clsx('h-3.5 w-3.5', isFolder ? 'text-secondary' : 'text-tertiary')}
              />
            </div>
            <div className="flex min-w-0 flex-col">
              <span
                className="truncate text-[12.5px] leading-tight text-main"
                title={isFolder ? t('{path} (folder)', { path: filePath }) : filePath}
              >
                {name}
              </span>
              <span className="text-[10px] font-medium uppercase leading-tight text-tertiary">
                {typeLabel}
              </span>
            </div>
            <button
              type="button"
              onClick={removeAttachment}
              className="attachment-remove"
              title={isFolder ? t('Remove folder') : t('Remove file')}
              aria-label={
                isFolder ? t('Remove folder {name}', { name }) : t('Remove file {name}', { name })
              }
            >
              <X className="h-2.5 w-2.5" strokeWidth={2.5} />
            </button>
          </div>
        )
      })}
      {pastes.items.map((item) => (
        <PasteChip key={item.id} item={item} pastes={pastes} />
      ))}
      <ImageLightbox
        images={previewable.map((p) => ({ url: imageThumbs[p], fileName: fileNameFromPath(p) }))}
        index={preview}
        onIndexChange={setPreview}
      />
    </div>
  )
}
