import clsx from 'clsx'
import { CircleAlert, File, Folder, Loader2 } from 'lucide-react'

import { t } from '../../../i18n'
import { Button } from '../../ui/button'
import { useReportVisibleError } from '../../VisibleErrorReporter'

import { filesBesidePreviews, formatTransferBytes, previewKind } from './transferDownloads'
import { TransferPreviews } from './transferPreviews'
import { UploadingPreviews } from './UploadingPreviews'

import type { TransferUploadPart } from './parts'
import type { TransferFailure } from './transferPreviews'

// User-uploaded files. Bytes already live in the transfer store;
// the agent pulls them into its sandbox. Read-only card (no actions but Retry).
// Media preview above it; the card lists only the rest, or is dropped when none is left.
// Files that can no longer be read keep their tiles, which say why.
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
  const readTeam =
    part.status !== 'uploading' && part.status !== 'error' && part.groupId ? teamId : undefined

  if (!readTeam) return <UploadedFilesList part={part} rows={part.files} />
  const expected = part.archive ? 0 : part.files.filter((f) => previewKind(f)).length
  const files = (
    <TransferPreviews
      teamId={readTeam}
      groupId={part.groupId}
      expected={expected}
      alignEnd={alignEnd}
      channelId={channelId}
    >
      {(previewed, failure, retry) => {
        const rows = part.archive ? part.files : filesBesidePreviews(part.files, previewed)

        return (
          rows.length > 0 && (
            <UploadedFilesList part={part} rows={rows} failure={failure} onRetry={retry} />
          )
        )
      }}
    </TransferPreviews>
  )

  // No previews to line up with: the list places itself.
  if (expected === 0) return files

  return (
    <div
      className={clsx(
        'flex max-w-[480px] flex-col',
        alignEnd ? 'items-end self-end' : 'items-start self-start',
      )}
    >
      {files}
    </div>
  )
}

function UploadedFilesList({
  part,
  rows,
  failure = null,
  onRetry,
}: {
  part: TransferUploadPart
  rows: TransferUploadPart['files']
  /** Why the uploaded files can no longer be read, when they cannot. */
  failure?: TransferFailure | null
  onRetry?: () => void
}) {
  const uploading = part.status === 'uploading'
  const errored = part.status === 'error'

  useReportVisibleError(errored ? 'Agent attachment upload failed.' : null, 'agent_upload_failed')
  const listed = uploading ? rows.filter((file) => !file.previewUrl) : rows

  return (
    <>
      <UploadingPreviews files={uploading ? rows : []} />
      <div className="flex max-w-[480px] flex-wrap justify-end gap-1.5 self-end">
        {listed.map((f, i) => {
          const failed = errored || f.status === 'failed'
          const Icon = uploadIcon(uploading, failed, part.archive)
          const unread = failed ? null : failure

          return (
            <span
              key={`${f.fileName}:${String(i)}`}
              title={f.fileName}
              className={clsx(
                'attachment-tile flex h-14 max-w-full items-center gap-2.5 bg-surface-sunken px-3 text-left',
                // The sentence sets the width, never the file's name.
                unread === 'gone' ? 'w-fit min-w-[220px]' : 'w-[220px] min-w-0',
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
                <span
                  className={clsx(
                    'truncate text-[13px] leading-[18px]',
                    unread === 'gone' && 'w-0 min-w-full',
                  )}
                >
                  {f.fileName}
                </span>
                <span
                  className={clsx('truncate text-[11px] leading-4', !failed && 'text-tertiary')}
                >
                  {failed ? t('Upload failed') : fileDetail(part, f, unread)}
                </span>
              </span>
              {unread === 'error' && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="-mr-1.5 ml-auto shrink-0"
                  onClick={onRetry}
                >
                  {t('Retry')}
                </Button>
              )}
            </span>
          )
        })}
      </div>
    </>
  )
}

/** What a file's tile says under its name. */
function fileDetail(
  part: TransferUploadPart,
  file: TransferUploadPart['files'][number],
  unread: TransferFailure | null,
) {
  if (unread === 'gone') return t('File expired — no longer available.')
  if (unread) return t('Unavailable')
  const entries = part.archive ? part.archiveEntryCount : null

  if (entries != null) return entries === 1 ? t('1 file') : t('{n} files', { n: String(entries) })
  const dot = file.fileName.lastIndexOf('.')
  const kind = dot < 0 ? '' : file.fileName.slice(dot + 1).toUpperCase()

  return [kind, formatTransferBytes(file.size)].filter(Boolean).join(' · ')
}

function uploadIcon(uploading: boolean, failed: boolean, archive?: boolean) {
  if (uploading) return Loader2
  if (failed) return CircleAlert

  return archive ? Folder : File
}
