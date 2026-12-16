import { strFromU8, unzipSync } from 'fflate'

export const DOCX_MAX_BYTES = 5 * 1024 * 1024

export type DocxErrorCode = 'encrypted' | 'too_large' | 'invalid'

export type DocxMediaPart = { mime: string; data: Uint8Array }

export type DocxArchiveParts = {
  xml: Record<string, string>
  media: Record<string, DocxMediaPart>
}

export class DocxError extends Error {
  readonly code: DocxErrorCode

  constructor(code: DocxErrorCode, message: string) {
    super(message)
    this.name = 'DocxError'
    this.code = code
  }
}

const MAX_ENTRIES = 256
const MAX_PART_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_BYTES = 8 * 1024 * 1024
const MAX_MEDIA_FILES = 16

const XML_PART = /^word\/(?:document\.xml|styles\.xml|numbering\.xml|_rels\/document\.xml\.rels)$/
const MEDIA_PART = /^word\/media\/[^/]+\.(?:png|jpe?g|gif|webp)$/i

// Password-protected OOXML documents are wrapped in an OLE2 compound container.
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

function isOle2(bytes: Uint8Array): boolean {
  return bytes.length >= OLE2_MAGIC.length && OLE2_MAGIC.every((b, i) => bytes[i] === b)
}

export function detectSafeImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  const head6 = String.fromCharCode(...bytes.subarray(0, 6))

  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif'
  if (
    String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
  )
    return 'image/webp'

  return null
}

/** Runs in a disposable worker: never extract macros, OLE objects, SVG/EMF/WMF, or external parts. */
export function unpackDocx(bytes: Uint8Array): DocxArchiveParts {
  if (!bytes.length) throw new DocxError('invalid', 'Empty DOCX file')
  if (bytes.length > DOCX_MAX_BYTES) throw new DocxError('too_large', 'DOCX size limit')
  if (isOle2(bytes)) throw new DocxError('encrypted', 'Password-protected DOCX')
  let entries = 0
  let total = 0
  let mediaCount = 0
  const names = new Set<string>()
  let files: Record<string, Uint8Array>

  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        if (++entries > MAX_ENTRIES || names.has(file.name))
          throw new DocxError('invalid', 'DOCX entry limit')
        names.add(file.name)
        const isXml = XML_PART.test(file.name)
        const isMedia = !isXml && MEDIA_PART.test(file.name)

        if (!isXml && !isMedia) return false
        if (isMedia && mediaCount >= MAX_MEDIA_FILES) return false
        if (
          !Number.isSafeInteger(file.size) ||
          file.size < 0 ||
          !Number.isSafeInteger(file.originalSize) ||
          file.originalSize < 0 ||
          (file.compression !== 0 && file.compression !== 8)
        )
          throw new DocxError('invalid', 'DOCX invalid ZIP entry')
        // Account for every entry separately: overlapping stored entries can duplicate bytes.
        const allocation = Math.max(file.size, file.originalSize)

        if (allocation > MAX_PART_BYTES || total + allocation > MAX_TOTAL_BYTES) {
          if (isMedia) return false
          throw new DocxError('invalid', 'DOCX expansion limit')
        }
        total += allocation
        if (isMedia) mediaCount++

        return true
      },
    })
  } catch (error) {
    if (error instanceof DocxError) throw error
    throw new DocxError('invalid', 'Invalid DOCX archive')
  }

  const xml: Record<string, string> = {}
  const media: Record<string, DocxMediaPart> = {}
  let actualTotal = 0

  for (const [name, data] of Object.entries(files)) {
    actualTotal += data.length
    if (data.length > MAX_PART_BYTES || actualTotal > MAX_TOTAL_BYTES) {
      if (MEDIA_PART.test(name)) continue
      throw new DocxError('invalid', 'DOCX XML limit')
    }
    if (XML_PART.test(name)) {
      xml[name] = strFromU8(data)
    } else if (MEDIA_PART.test(name)) {
      const mime = detectSafeImageMime(data)

      if (mime) media[name] = { mime, data }
    }
  }
  if (!xml['word/document.xml']) throw new DocxError('invalid', 'Missing word/document.xml')

  return { xml, media }
}
