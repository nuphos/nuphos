import { t } from '../i18n/index.ts'

import { DocxError, DOCX_MAX_BYTES } from './docxArchive.ts'
import { parseDocxParts } from './docxXml.ts'

import type { DocxArchiveParts, DocxErrorCode } from './docxArchive.ts'
import type { DocxBlock } from './docxXml.ts'

export { DocxError, DOCX_MAX_BYTES }
export type { DocxBlock, DocxErrorCode }

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const EXCLUDED_WORD_EXT = /\.(?:doc|docm|dotx|dotm)$/i

/** Recognize .docx by extension or MIME type; exclude legacy .doc and macro-enabled formats. */
export function isDocxFile(fileName: string, contentType?: string | null): boolean {
  const name = fileName.trim()

  if (EXCLUDED_WORD_EXT.test(name)) return false
  if (/\.docx$/i.test(name)) return true
  const mime = (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase()

  return mime === DOCX_MIME
}

export function loadDocx(bytes: Uint8Array, signal: AbortSignal): Promise<DocxBlock[]> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DocxError('invalid', 'DOCX cancelled'))

      return
    }
    const worker = new Worker(new URL('./docxArchive.worker.ts', import.meta.url), {
      type: 'module',
    })
    const stop = () => {
      worker.terminate()
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      stop()
      reject(new DocxError('invalid', 'DOCX cancelled'))
    }
    const timer = setTimeout(abort, 5000)

    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = () => {
      stop()
      reject(new DocxError('invalid', 'DOCX unavailable'))
    }
    worker.onmessage = (
      event: MessageEvent<{ parts?: DocxArchiveParts; errorCode?: DocxErrorCode }>,
    ) => {
      stop()
      try {
        if (!event.data.parts)
          throw new DocxError(event.data.errorCode ?? 'invalid', 'DOCX unavailable')
        resolve(parseDocxParts(event.data.parts))
      } catch (error) {
        reject(error instanceof DocxError ? error : new DocxError('invalid', 'DOCX unavailable'))
      }
    }
    worker.postMessage(bytes)
  })
}

export function docxErrorCopy(code: DocxErrorCode): { title: string; description: string } {
  if (code === 'too_large')
    return {
      title: t('Too large to preview'),
      description: t('Files over 5 MB can be downloaded instead.'),
    }
  if (code === 'encrypted')
    return {
      title: t('Preview unavailable'),
      description: t('This file is password-protected.'),
    }

  return {
    title: t('Preview unavailable'),
    description: t('This file could not be previewed.'),
  }
}
