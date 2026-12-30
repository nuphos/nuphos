import { createHash } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { AppError } from '@/lib/errors'
import { importRuntimeFile } from '@/lib/claude-code-preview/runtime-file'
import { createTransfer, finalizeTransfer, resolveDownloads } from '@/lib/file-transfer/service'

import { BOT_LIMITS } from './manifest'

import type { BotBundleArchive } from './archive'
import type { ImportBatch, ImportItem } from './batch'
import type { BotBundle, ImportedBot } from './manifest'

export function importedFileReferences(
  text: string,
  files: ImportedBot['files'],
  sessionId: string,
) {
  let rendered = text

  for (const file of files)
    rendered = rendered.replaceAll(
      `{{file:${file.destination}}}`,
      `imported/${sessionId}/${file.destination}`,
    )
  if (rendered.includes('{{file:'))
    throw new AppError(
      400,
      'missing_file_reference',
      'Instructions or a schedule prompt names a file that is not in the export. Add the file or remove the "{{file:" text, then export again.',
    )
  if (rendered.length > BOT_LIMITS.instructionChars)
    throw new AppError(
      400,
      'import_text_too_long',
      `Instructions or a schedule prompt exceeds ${BOT_LIMITS.instructionChars.toLocaleString('en-US')} characters once file paths are filled in. Shorten it, then export again.`,
      { length: rendered.length, limit: BOT_LIMITS.instructionChars },
    )

  return rendered
}

// As long as the session id an import gives a Bot, so the length checked is the final one.
const ANY_SESSION = '00000000-0000-0000-0000-000000000000'

/** Refuses a bundle whose Bots could not be created, before anything is. */
export function checkFileReferences(bundle: BotBundle) {
  for (const bot of bundle.bots)
    for (const text of [bot.instructions, ...bot.schedules.map((routine) => routine.prompt)])
      importedFileReferences(text, bot.files, ANY_SESSION)
}

export async function importBotFiles(
  batch: ImportBatch,
  item: ImportItem,
  source: ImportedBot,
  archive: BotBundleArchive,
  save: (item: ImportItem) => Promise<void>,
) {
  const scope = {
    userId: batch.userId,
    teamId: new ObjectId(batch.teamId),
    sessionId: item.sessionId,
  }

  // Sent in order, so a count says which arrived once the cleanup has cleared their names.
  const delivered = Math.max(item.deliveredCount ?? 0, item.deliveredFiles?.length ?? 0)

  for (const [index, file] of source.files.entries()) {
    if (index < delivered) continue
    await save(item)
    const bytes = archive.files.get(file.path)

    if (!bytes) throw new Error('Import file missing')
    let url: string | undefined

    if (bytes.length) {
      const group = await createTransfer(
        scope,
        'upload',
        [
          {
            fileName: file.destination.split('/').at(-1) ?? 'file',
            relPath: file.destination,
            size: bytes.length,
          },
        ],
        'Bot import',
      )
      const target = group.files[0]

      if (!target) throw new Error('Could not stage import file')
      const put = await fetch(target.uploadUrl, {
        method: 'PUT',
        body: Uint8Array.from(bytes),
        signal: AbortSignal.timeout(90_000),
      })

      if (!put.ok) throw new Error('Could not stage import file')
      await save(item)
      await finalizeTransfer(scope, group.groupId)
      const downloads = await resolveDownloads(scope, group.groupId)

      url = downloads.files[0]?.downloadUrl
      if (!url) throw new Error('Import file is not ready')
    }
    await importRuntimeFile({
      teamId: batch.teamId,
      userId: batch.userId,
      runtimeId: batch.runtimeId,
      sessionId: item.sessionId,
      destination: file.destination,
      url,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
    item.deliveredFiles = [...(item.deliveredFiles ?? []), file.path]
    item.deliveredCount = index + 1
    await save(item)
  }
}
