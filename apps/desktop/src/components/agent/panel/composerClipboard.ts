import { api } from '../../../api'

import { attachmentDragPaths } from './attachmentDrag'

/**
 * The local paths a drop attaches. An attachment dragged from another chat is
 * already a local file, so its path is used as-is; read synchronously, since
 * the drop's data is gone once the event returns.
 */
export function dropAttachmentPaths(dt: DataTransfer): Promise<string[]> {
  const dragged = attachmentDragPaths(dt)

  return dragged.length > 0 ? Promise.resolve(dragged) : saveClipboardAttachments(dt)
}

export function saveClipboardAttachments(data: DataTransfer): Promise<string[]> {
  return saveClipboardFiles(clipboardFiles(data))
}

export function clipboardFiles(data: DataTransfer): File[] {
  // Real local paths (dropped/pasted Finder items) are used AS-IS, like the
  // file/folder picker. Only clipboard bytes with no local path (e.g. a pasted
  // screenshot) are written to a temp file. Routing real paths through
  // savePastedAttachments recursively copied them — instant for a small file,
  // but multi-second for a large dropped folder (e.g. ~/go).
  const files = Array.from(data.files)
  const itemFiles = Array.from(data.items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)

  return [...files, ...itemFiles].filter(
    (file, index, list) =>
      list.findIndex(
        (candidate) => candidate.name === file.name && candidate.size === file.size,
      ) === index,
  )
}
export async function saveClipboardFiles(allFiles: File[]): Promise<string[]> {
  const directPaths = new Set<string>()
  const files: { name: string; type: string; bytes: ArrayBuffer }[] = []

  for (const file of allFiles) {
    const filePath = api.getPathForFile(file)

    if (filePath) {
      directPaths.add(filePath)
      continue
    }
    files.push({
      name: file.name || `pasted-${String(files.length + 1)}`,
      type: file.type,
      bytes: await file.arrayBuffer(),
    })
  }

  const savedFromBytes =
    files.length > 0 ? await api.savePastedAttachments({ paths: [], files }) : []

  return [...directPaths, ...savedFromBytes]
}
