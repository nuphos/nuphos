import { Readable } from 'node:stream'

import { ZipArchive } from 'archiver'

import { buildAtlasError } from '../atlas/error.ts'

import type { LocalEntry } from './types'

// fetch().body is a web ReadableStream; Node's pipeline/archiver want a Node
// Readable. (cast: undici's web stream type vs the global lib.dom one.)
export function toNodeStream(body: ReadableStream<Uint8Array>): Readable {
  return Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
}

// Normalize a backend/agent-provided relPath to a safe relative zip entry name:
// drop Windows drive letters, leading slashes, and any `.`/`..` segments so the
// produced archive can't become a zip-slip payload when the user extracts it.
export function safeZipEntryName(rel: string, fallback: string): string {
  const raw = (rel || fallback).replace(/\\/g, '/').replace(/^[a-zA-Z]:/, '')
  const parts = raw.split('/').filter((seg) => seg && seg !== '.' && seg !== '..')

  return parts.join('/') || fallback.replace(/[\\/]+/g, '_') || 'file'
}

// Zip the collected entries in memory, preserving relPath structure and UTF-8
// filename flags (cross-platform). Used for the folder / multi-file path. Stops
// once the archive passes `maxBytes`, so a huge folder is never packed whole and
// nothing is left on disk.
export async function zipEntries(entries: LocalEntry[], maxBytes: number): Promise<Buffer> {
  const archive = new ZipArchive({ zlib: { level: 6 } })
  const chunks: Buffer[] = []
  let size = 0

  for (const e of entries) {
    archive.file(e.path, { name: e.relPath })
  }
  // A failure also reaches the loop below, which reports it.
  archive.finalize().catch(() => undefined)
  for await (const chunk of archive as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBytes) {
      archive.abort()
      // With a code, the toast shows this sentence instead of dropping it.
      throw buildAtlasError(
        `The zipped attachments are over ${String(maxBytes / 1024 / 1024)} MB. Attach fewer files, or add the folder as a project instead.`,
        'attachments_too_large',
      )
    }
    chunks.push(chunk)
  }

  return Buffer.concat(chunks)
}
