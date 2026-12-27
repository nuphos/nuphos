import clsx from 'clsx'
import { CircleAlert, File, Folder, Loader2 } from 'lucide-react'

import { t } from '../../../i18n'
import { useReportVisibleError } from '../../VisibleErrorReporter'

import { filesBesidePreviews, formatTransferBytes, previewKind } from './transferDownloads'
import { TransferPreviews } from './transferPreviews'
import { UploadingPreviews } from './UploadingPreviews'

import type { TransferUploadPart } from './parts'

// User-uploaded files. Bytes already live in the transfer store;
// the agent pulls them into its sandbox. Read-only card (no actions here).
// Media preview above it; the card lists only the rest, or is dropped when none is left.
export function UploadedFilesCard({
  part,
  teamId,
  channelId,
  alignEnd = true,
}: {
  part: TransferUploadPart
  teamId?: string
  /** See TransferPreviews: a chat's uploads load through the chat. */
  channelId?: string
  /** Right-aligned, as the viewer's own files are. */
  alignEnd?: boolean
}) {
  const previewTeam =
    part.status !== 'uploading' &&
    part.status !== 'error' &&
    part.groupId &&
    !part.archive &&
    part.files.some((f) => previewKind(f))
      ? teamId
      : undefined

  if (!previewTeam) return <UploadedFilesList part={part} rows={part.files} />

  return (
    <div
      className={clsx(
        'flex max-w-[480px] flex-col',
        alignEnd ? 'items-end self-end' : 'items-start self-start',
      )}
    >
      <TransferPreviews
        teamId={previewTeam}
        groupId={part.groupId}
        expected={part.files.filter((f) => previewKind(f)).length}
        alignEnd={alignEnd}
        channelId={channelId}
      >
        {(previewed) => {
          const rows = filesBesidePreviews(part.files, previewed)

          return rows.length > 0 && <UploadedFilesList part={part} rows={rows} />
        }}
      </TransferPreviews>
    </div>
  )
}

function UploadedFilesList({
  part,
  rows,
}: {
  part: TransferUploadPart
  rows: TransferUploadPart['files']
}) {
  const uploading = part.status === 'uploading'
  const errored = part.status === 'error'

  useReportVisibleError(errored ? 'Agent attachment upload failed.' : null, 'agent_upload_failed')
  const entries = part.archiveEntryCount
  const listed = uploading ? rows.filter((file) => !file.previewUrl) : rows

  return (
    <>
      <UploadingPreviews files={uploading ? rows : []} />
      <div className="flex max-w-[480px] flex-wrap justify-end gap-1.5 self-end">
        {listed.map((f, i) => {
          const failed = errored || f.status === 'failed'
          const Icon = uploadIcon(uploading, failed, part.archive)

          const kind = f.fileName.includes('.') ? f.fileName.split('.').pop()!.toUpperCase() : ''
          const detail = failed
            ? t('Upload failed')
            : part.archive && entries != null
              ? entries === 1
                ? t('1 file')
                : t('{n} files', { n: String(entries) })
              : [kind, formatTransferBytes(f.size)].filter(Boolean).join(' · ')

          return (
            <span
              key={`${f.fileName}:${String(i)}`}
              title={f.fileName}
              className={clsx(
                'attachment-tile flex h-14 w-[220px] min-w-0 max-w-full items-center gap-2.5 bg-surface-sunken px-3 text-left',
                failed ? 'text-error' : 'text-main',
              )}
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-sheet">
                <Icon
                  className={clsx(
                    'h-3.5 w-3.5',
                    uploading && 'animate-spin',
                    !failed && 'text-secondary',
                  )}
                />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[13px] leading-[18px]">{f.fileName}</span>
                <span
                  className={clsx('truncate text-[11px] leading-4', !failed && 'text-tertiary')}
                >
                  {detail}
                </span>
              </span>
            </span>
          )
        })}
      </div>
    </>
  )
}

function uploadIcon(uploading: boolean, failed: boolean, archive?: boolean) {
  if (uploading) return Loader2
  if (failed) return CircleAlert

  return archive ? Folder : File
}
