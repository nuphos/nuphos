// What a person wrote in an app send, as one string, so a resent copy of a waiting
// message is told apart from a different message under the same id.
import { createHash } from 'node:crypto'

type Part = Record<string, unknown>

const text = (value: unknown) => (typeof value === 'string' ? value : '')

// A data: URL is the content itself. A link's query may be a signature that a refresh replaces.
const lasting = (url: string) => (url.startsWith('data:') ? url : (url.split(/[?#]/, 1)[0] ?? ''))

/** The fields of one part its sender wrote; none for what a client or the server adds. */
function writtenFields(part: Part): string[] {
  if (part.type === 'text') return part.text ? ['text', text(part.text)] : []
  // A send wraps an upload in data-attachment; a stored copy holds the upload itself.
  const upload = (part.type === 'data-attachment' ? part.data : part) as Part | null | undefined

  if (upload?.type === 'transfer-upload') return ['upload', text(upload.groupId)]
  if (part.type !== 'file' && part.type !== 'image') return []

  return [
    'file',
    text(part.mediaType),
    text(part.filename ?? part.fileName),
    lasting(text(part.url)),
  ]
}

/** The sender, their text and their attachments. Metadata and upload status do not count. */
export function sentContentHash(actorUserId: string, parts: unknown): string {
  const hash = createHash('sha256')
  // Length-prefixed, so no value can read as two; inline photos are never copied into one string.
  const add = (value: string) => hash.update(`${value.length}:`).update(value)

  add(actorUserId)
  for (const part of Array.isArray(parts) ? parts : []) {
    if (part && typeof part === 'object') writtenFields(part as Part).forEach(add)
  }

  return hash.digest('hex')
}
