import { parseAtlasError } from '../api/errors.ts'
import { api } from '../api.ts'
import { PDF_PREVIEW_BYTES_MAX } from '../components/agent/panel/transferDownloads.ts'
import { t } from '../i18n/index.ts'

export type RuntimeFileSource = {
  teamId: string
  sessionId: string
  runtimeId: string
  label: string
  /** The open file was read from this computer rather than the agent's workspace. */
  local?: boolean
}
export type RuntimeFileTransfer = Awaited<ReturnType<typeof api.atlasTransferRuntimeFile>>
export type RuntimeMediaKind = 'image' | 'video' | 'audio' | 'pdf'

/** Non-media preview cap for Files (matches chat attachment text/XLSX previews). */
export const PREVIEW_TRANSFER_BYTES_MAX = 5 * 1024 * 1024

const MEDIA: [RuntimeMediaKind, RegExp][] = [
  ['image', /\.(png|jpe?g|gif|webp|bmp|svg)$/i],
  ['video', /\.(mp4|mov|m4v|webm)$/i],
  ['audio', /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus)$/i],
  ['pdf', /\.pdf$/i],
]

export const mediaKind = (name: string) => MEDIA.find(([, pattern]) => pattern.test(name))?.[0]
export const tooLargeError = (error: unknown) => parseAtlasError(error).code === 'file_too_large'

export function isThisComputerError(error: unknown): boolean {
  const details = parseAtlasError(error).details

  return Boolean(
    details &&
    typeof details === 'object' &&
    'origin' in details &&
    details.origin === 'this-computer',
  )
}

export function shownSource(target: RuntimeFileSource, origin?: unknown): RuntimeFileSource {
  return origin === 'this-computer' ? { ...target, label: t('This computer'), local: true } : target
}

function previewTooLargeError() {
  return new Error(
    `__ATLAS_API_ERROR__${JSON.stringify({
      code: 'file_too_large',
      message: 'File preview is limited to 5 MB.',
    })}`,
  )
}

// Media goes through the transfer store so video/audio seek from a presigned
// URL. A PDF is read whole by the main process, since the viewer needs its
// type and the store sends no CORS headers for a renderer fetch.
export async function transferMedia(
  target: RuntimeFileSource,
  path: string,
  kind: RuntimeMediaKind,
  linkedPath: string,
) {
  const transfer = await (
    path === linkedPath ? api.atlasTransferLinkedFile : api.atlasTransferRuntimeFile
  )(target.teamId, target.runtimeId, target.sessionId, path)

  if (kind !== 'pdf') return { kind, url: transfer.url, transfer }
  const { groupId, fileId } = transfer
  const bytes = await api.fileTransferReadOne({
    teamId: target.teamId,
    groupId,
    fileId,
    maxBytes: PDF_PREVIEW_BYTES_MAX,
  })

  if (!bytes) throw new Error(t('Preview unavailable'))

  return {
    kind,
    url: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })),
    transfer,
  }
}

// Remote non-media files over the 750 KiB inline job stdout cap fall back to
// the transfer store with a server-side 5 MiB preflight and bounded main read.
export async function transferPreviewBytes(
  target: RuntimeFileSource,
  path: string,
  linkedPath: string,
) {
  const transfer = await (
    path === linkedPath ? api.atlasTransferLinkedFile : api.atlasTransferRuntimeFile
  )(target.teamId, target.runtimeId, target.sessionId, path, PREVIEW_TRANSFER_BYTES_MAX)

  // Older backends ignore maxBytes; bail before reading the body when size is already over the cap.
  if (transfer.size > PREVIEW_TRANSFER_BYTES_MAX) throw previewTooLargeError()
  const bytes = await api.fileTransferReadOne({
    teamId: target.teamId,
    groupId: transfer.groupId,
    fileId: transfer.fileId,
    maxBytes: PREVIEW_TRANSFER_BYTES_MAX,
  })

  if (!bytes) throw new Error(t('Preview unavailable'))

  return {
    bytes,
    transfer,
    shown: shownSource(target, 'origin' in transfer ? transfer.origin : undefined),
  }
}

// The file a chat link named may be on this computer or the agent's, and the
// pane says which: a local copy can differ from the agent's. Anything browsed
// from there on is the agent's workspace.
export async function readFile(target: RuntimeFileSource, path: string, linkedPath: string) {
  const args = [target.teamId, target.runtimeId, target.sessionId, path] as const

  if (path !== linkedPath) return { file: await api.atlasReadRuntimeFile(...args), shown: target }
  const file = await api.atlasReadLinkedFile(...args)

  return { file, shown: shownSource(target, file.origin) }
}
