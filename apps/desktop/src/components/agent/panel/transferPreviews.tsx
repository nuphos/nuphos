import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '../../../api'
import { isTransferGone } from '../../../api/errors'

import { RefTile } from './AttachmentRefViews'
import { copyTransferImage } from './copyTransferImage'
import { ImageLightbox } from './ImageLightbox'
import { VideoThumb } from './MediaPreview'
import { ImageAttachmentThumb } from './messageInline'
import { previewKind } from './transferDownloads'

import type { FileTransferFile } from '../../../types'
import type { ReactNode } from 'react'

/** Why a group's files could not be read: gone for good, or a failure a retry may fix. */
export type TransferFailure = 'gone' | 'error'

// Inline previews for the images, videos and audio in a transfer group (or several,
// drawn as one row with one pager), whichever side sent it. Presigned URLs last minutes, so a preview that breaks after
// its links have aged re-resolves them. Every one gets the same square, drawn
// empty while the links resolve; the preview opens any of them full size (or
// plays it) and steps through all of them. `children` receives the names of
// the files actually previewed (null while resolving), so a card can list
// every other file as a row, then why a group could not be read (null when all
// were) and a retry, so a card can say so.
export function TransferPreviews({
  teamId,
  groupId,
  expected,
  onDownload,
  alignEnd = false,
  channelId,
  children,
}: {
  teamId: string
  groupId: string | readonly string[]
  /** How many previews the group should have, drawn as empty boxes until resolved. */
  expected: number
  /** Right-align the thumbnails, for files the user sent. */
  alignEnd?: boolean
  onDownload?: (file: FileTransferFile & { groupId: string }) => void
  /** A chat's files load through the chat, so every member sees them. */
  channelId?: string
  children?: (
    previewed: ReadonlySet<string> | null,
    failure: TransferFailure | null,
    retry: () => void,
  ) => ReactNode
}) {
  const [files, setFiles] = useState<(FileTransferFile & { groupId: string })[] | null>(null)
  const [failure, setFailure] = useState<TransferFailure | null>(null)
  // A stable key for the effect: an array prop is a new value on every render.
  const groups = typeof groupId === 'string' ? groupId : groupId.join(',')
  const [preview, setPreview] = useState<number | null>(null)
  /** Counts the reads the reader asked for. */
  const [attempt, setAttempt] = useState(0)
  const resolvedAt = useRef(0)
  const resolve = useCallback(() => {
    resolvedAt.current = Date.now()
    const failures: TransferFailure[] = []

    void Promise.all(
      groups.split(',').map((id) =>
        api
          .fileTransferResolve({ teamId, groupId: id, ...(channelId ? { channelId } : {}) })
          .then((resolved) => resolved.files.map((f) => ({ ...f, groupId: id })))
          // An expired group has nothing to show; the others still do.
          .catch((reason: unknown) => {
            failures.push(isTransferGone(reason) ? 'gone' : 'error')

            return []
          }),
      ),
    ).then((resolved) => {
      setFiles(resolved.flat().filter((f) => f.downloadUrl && previewKind(f)))
      setFailure(failures.includes('error') ? 'error' : (failures[0] ?? null))
    })
  }, [teamId, groups, channelId])

  useEffect(resolve, [resolve, attempt])
  // Asked for by the reader: back to loading, so the press shows.
  const reload = () => {
    setFiles(null)
    setAttempt((n) => n + 1)
  }
  const rowClass = clsx('mb-2 flex flex-wrap gap-2', alignEnd && 'justify-end')

  if (files === null)
    return (
      <>
        {expected > 0 && (
          <div className={rowClass}>
            {Array.from({ length: expected }, (_, i) => (
              <ImageAttachmentThumb key={i} size="md" fileName="" />
            ))}
          </div>
        )}
        {children?.(null, null, reload)}
      </>
    )
  // A link that fails right after resolving is broken, not expired: don't loop.
  const retry = () => {
    if (Date.now() - resolvedAt.current > 60_000) resolve()
  }
  const media = files.flatMap((f) => {
    const kind = previewKind(f)

    return f.downloadUrl
      ? [{ ...f, url: f.downloadUrl, video: kind === 'video', audio: kind === 'audio' }]
      : []
  })

  return (
    <>
      {media.length > 0 && (
        <div className={rowClass}>
          {media.map((f, i) => (
            <RefTile
              key={f.id}
              source={f.groupId}
              fileName={f.fileName}
              url={f.url}
              video={f.video}
              onOpen={() => setPreview(i)}
            >
              {f.video || f.audio ? (
                <VideoThumb
                  url={f.url}
                  name={f.fileName}
                  audio={f.audio}
                  onOpen={() => setPreview(i)}
                  onError={retry}
                />
              ) : (
                <ImageAttachmentThumb
                  size="md"
                  url={f.url}
                  fileName={f.fileName}
                  transfer={f}
                  onOpen={() => setPreview(i)}
                  onError={retry}
                />
              )}
            </RefTile>
          ))}
          <ImageLightbox
            images={media}
            index={preview}
            onIndexChange={setPreview}
            onDownload={onDownload && ((i) => onDownload(media[i]))}
            onCopy={(i) => {
              const { groupId: transferGroupId, id, fileName, contentType } = media[i]

              void copyTransferImage({
                teamId,
                channelId,
                groupId: transferGroupId,
                fileId: id,
                fileName,
                contentType,
              })
            }}
          />
        </div>
      )}
      {children?.(new Set(media.map((f) => f.fileName)), failure, reload)}
    </>
  )
}
