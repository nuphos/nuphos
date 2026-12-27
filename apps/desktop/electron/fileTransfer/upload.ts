import { promises as fs } from 'node:fs'

import { postFileTransfer } from '../atlas.ts'

import { collectEntries, deriveArchiveName } from './local-entries.ts'
import { uploadEntriesIndividually } from './upload-entries.ts'
import { zipEntries } from './zip.ts'

import type { CreatedTransfer, LocalEntry, TransferGroup } from './types'

// The backend's per-transfer file cap (config.fileTransfer.maxFiles).
const MAX_FILES_PER_TRANSFER = 20
// The backend's per-file size cap (config.fileTransfer.maxBytes).
const MAX_BYTES_PER_FILE = 100 * 1024 * 1024

// Upload local files/directories as a transfer group:
//  - picked files upload as-is, one object each, so the agent reads them
//    directly and the chat can preview images and videos;
//  - a folder, more files than one transfer allows, or picks that share a
//    file name are packed into ONE .zip object that the agent extracts after
//    pull (structure kept, no OS junk, mirrors the download archive).
// Bytes go Electron-main → S3 directly; the backend only signs URLs.
export async function uploadFiles(args: {
  teamId: string
  sessionId?: string
  filePaths: string[]
  label?: string
}): Promise<TransferGroup> {
  const { teamId, sessionId, filePaths, label } = args
  const entries = await collectEntries(filePaths)

  if (entries.length === 0) throw new Error('No files to upload')
  const stats = await Promise.all(filePaths.map((p) => fs.stat(p)))

  // Created items are matched back by relPath, so same-named picks from
  // different folders go in the archive.
  const distinctNames = new Set(entries.map((e) => e.relPath)).size === entries.length

  if (stats.every((s) => s.isFile()) && entries.length <= MAX_FILES_PER_TRANSFER && distinctNames) {
    return uploadEntriesIndividually(teamId, sessionId, entries, postFileTransfer, label)
  }
  const singleDir = filePaths.length === 1 && stats[0].isDirectory()

  return uploadEntriesAsArchive(
    teamId,
    sessionId,
    entries,
    deriveArchiveName(filePaths, singleDir, label),
    label,
  )
}

// Archive path: zip everything in memory → create intent → PUT → finalize.
async function uploadEntriesAsArchive(
  teamId: string,
  sessionId: string | undefined,
  entries: LocalEntry[],
  archiveName: string,
  label?: string,
): Promise<TransferGroup> {
  const zip = await zipEntries(entries, MAX_BYTES_PER_FILE)
  const created = await postFileTransfer<CreatedTransfer>(teamId, sessionId, '', {
    direction: 'upload',
    ...(label ? { label } : {}),
    files: [
      {
        fileName: archiveName,
        relPath: archiveName,
        size: zip.length,
        contentType: 'application/zip',
      },
    ],
  })
  const item = created.files[0]

  if (!item) throw new Error('Upload was not accepted by the server')
  const res = await fetch(item.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/zip' },
    body: new Uint8Array(zip),
  })

  if (!res.ok) throw new Error(`Upload failed for ${archiveName}: HTTP ${String(res.status)}`)
  const group = await postFileTransfer<TransferGroup>(
    teamId,
    sessionId,
    `/${created.groupId}/finalize`,
  )

  return { ...group, archive: true, archiveEntryCount: entries.length }
}
