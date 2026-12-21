import clsx from 'clsx'
import { File as FileIcon, Folder as FolderIcon, LoaderCircle, RotateCw, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { t } from '../../../i18n'
import { UiIcon } from '../../ui/ui-icon'

import { setAttachmentDragData } from './attachmentDrag'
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
    <div className="relative h-12 w-12 shrink-0 rounded-lg border border-line-control bg-surface-sheet">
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
        className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-main bg-elevated text-secondary shadow-sm hover:text-main"
        onClick={() => pastes.remove(item.id)}
      >
        <X size={10} />
      </button>
    </div>
  )
}
export function AttachmentChips({ state, pastes }: { state: ComposerState; pastes: Pastes }) {
  const { filePaths, folderPaths, imageThumbs } = state

  function onRemove(path: string) {
    pastes.cancelSend()
    state.removeAttachment(path)
  }
  const [preview, setPreview] = useState<number | null>(null)

  if (!filePaths.length && !pastes.items.length) return null
  const previewable = filePaths.filter((p) => isImageAttachmentPath(p) && imageThumbs[p])
  const images = filePaths.filter(isImageAttachmentPath)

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

        if (isImage) {
          return (
            <div key={filePath} data-attachment-path={filePath} className="contents">
              <ImageAttachmentThumb
                url={imageThumbs[filePath]}
                fileName={fileNameFromPath(filePath)}
                badge={`#${String(images.indexOf(filePath) + 1)}`}
                onRemove={removeAttachment}
                onOpen={() => setPreview(previewable.indexOf(filePath))}
              />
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
            className="surface-raised group relative flex h-12 max-w-[220px] items-center gap-2.5 rounded-lg bg-agentCanvas pl-2 pr-3"
          >
            <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-surface-sunken">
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
              className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-main bg-elevated text-secondary shadow-sm hover:text-main"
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
