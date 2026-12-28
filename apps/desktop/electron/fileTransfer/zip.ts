import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'

import { ZipArchive } from 'archiver'

import { buildAtlasError } from '../atlas/error.ts'

import type { LocalEntry } from './types'
import type { ReadStream } from 'node:fs'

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
  let reading: ReadStream | undefined
  // With a code, the toast shows this sentence instead of dropping it.
  const tooLarge = () =>
    buildAtlasError(
      `The zipped attachments are over ${String(maxBytes / 1024 / 1024)} MB. Attach fewer files, or add the folder as a project instead.`,
      'attachments_too_large',
    )

  archive.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size > maxBytes) reading?.destroy(tooLarge())
    else chunks.push(chunk)
  })
  archive.on('error', (err) => reading?.destroy(err))
  // Files are opened one at a time, by us: `archive.abort()` would leave the one
  // being read open, so a refused (then deleted) file would still hold disk space.
  for (const e of entries) {
    // A file deleted since it was listed is left out, not a failed upload.
    const file = await open(e.path).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    })

    if (!file) continue
    const stats = await file.stat()

    reading = file.createReadStream()
    archive.append(reading, { name: e.relPath, stats })
    await finished(reading)
    if (size > maxBytes) throw tooLarge()
  }
  await archive.finalize()
  if (size > maxBytes) throw tooLarge()

  return Buffer.concat(chunks)
}
