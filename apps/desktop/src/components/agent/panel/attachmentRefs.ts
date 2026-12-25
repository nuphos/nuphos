// `[Image #N]` / `[Video #N]` in a message point at its Nth attached image or
// video. Images and videos are numbered separately, in the order attached.
import { outsideFences } from './messageMentionText.ts'
import { fileNameFromPath } from './textUtils.ts'

export type RefKind = 'image' | 'video'

/** A fragment, so sanitizing keeps it and it never leaves the app. */
export const ATTACHMENT_HREF = '#attachment:'
export const ATTACHMENT_REF = /\[(Image|Video) #(\d+)\]/g

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp)$/i
const VIDEO_NAME = /\.(mp4|mov|m4v|webm)$/i

export function refKind(path: string): RefKind | null {
  const name = fileNameFromPath(path)

  if (IMAGE_NAME.test(name)) return 'image'

  return VIDEO_NAME.test(name) ? 'video' : null
}

export type RefKey = `${RefKind}:${number}`
export type RefCounts = Record<RefKind, number>

export function countRefKinds(names: readonly string[]): RefCounts {
  const counts = { image: 0, video: 0 }

  for (const name of names) {
    const kind = refKind(name)

    if (kind) counts[kind] += 1
  }

  return counts
}

/**
 * Turns each token that has an attachment into a markdown link. One without
 * (removed, packed into a zip, typed by hand) stays as typed, and so does code.
 */
export function linkAttachmentRefs(text: string, counts: RefCounts): string {
  return outsideFences(text, (prose) =>
    prose
      // Odd segments are inline code spans.
      .split(/(`+[^`]*`+)/)
      .map((segment, i) =>
        i % 2
          ? segment
          : segment.replace(ATTACHMENT_REF, (token, word: string, digits: string) => {
              const kind = word.toLowerCase() as RefKind
              const n = Number(digits)

              return n >= 1 && n <= counts[kind]
                ? `[${word} ${String(n)}](${ATTACHMENT_HREF}${kind}:${String(n)})`
                : token
            }),
      )
      .join(''),
  )
}

export function parseRefHref(href: string): { kind: RefKind; n: number } | null {
  const match = /^#attachment:(image|video):(\d+)$/.exec(href)

  return match ? { kind: match[1] as RefKind, n: Number(match[2]) } : null
}

/** The attachments the text points at, for the number badge on their tiles. */
export function referencedRefs(text: string, counts: RefCounts): Set<RefKey> {
  const out = new Set<RefKey>()

  for (const match of linkAttachmentRefs(text, counts).matchAll(/#attachment:(image|video):(\d+)/g))
    out.add(`${match[1] as RefKind}:${Number(match[2])}`)

  return out
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.round(seconds)

  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`
}

/** Counts one more file of `kind`: its number in the message. */
export function nextRefNumber(counts: RefCounts, kind: RefKind): number {
  counts[kind] += 1

  return counts[kind]
}

export type RefSource = { source: string; names: string[] }

/** The uploads a message's references can point at: an archive or a failed one shows no tile. */
export const uploadSources = (
  uploads: {
    groupId: string
    files: { fileName: string }[]
    archive?: unknown
    status?: string
  }[],
): RefSource[] =>
  uploads
    .filter((u) => !u.archive && u.status !== 'error')
    .map((u) => ({ source: u.groupId, names: u.files.map((f) => f.fileName) }))

/** How many images and videos a message carries, over its uploads in order. */
export const refCounts = (sources: RefSource[]): RefCounts =>
  countRefKinds(sources.flatMap((s) => s.names))
