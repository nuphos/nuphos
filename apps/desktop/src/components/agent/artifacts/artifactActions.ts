// What the artifact tab's toolbar does with a version.
import { t } from '../../../i18n/index.ts'
import { isFilePreviewId } from '../../../lib/filePreviews.ts'
import { toast } from '../../ui/toast.ts'

import { boardFromArtifact } from './artifactBoard.ts'
import { exportArtifact } from './artifactExport.ts'
import { artifactFileName, artifactMimeType } from './artifactPayload.ts'

import type { BoardCreateInput } from '../../../api/app-types.ts'
import type { ArtifactVersion } from './artifactPayload.ts'

export function fixPrompt(version: ArtifactVersion, errors: string[]): string {
  const list = errors.map((message) => `- ${message}`).join('\n')
  const subject = errors.length === 1 ? 'this error' : 'these errors'

  return `The artifact "${version.title}" (version ${String(version.version)}) reports ${subject} in its preview:\n\n${list}\n\nPlease fix it and show the new version.`
}

/** Say what the saved copy lacks: remote files the page loads that could not be inlined. */
function warnMissing(missing: string[], fileName: string) {
  const count = missing.length

  if (count === 0) return
  toast.error(
    count === 1
      ? t('Saved without 1 thing it loads from the web')
      : t('Saved without {count} things it loads from the web', { count: String(count) }),
    t('Parts of {fileName} may not work offline: {missing}', {
      fileName,
      missing: `${missing.slice(0, 3).join(', ')}${count > 3 ? '…' : ''}`,
    }),
  )
}

let savingToBoards = false

type CreateBoard = (teamId: string, input: BoardCreateInput) => Promise<{ updated?: boolean }>

/** Keep the page as a team Board, listed and shared like any other. The exported
 * file is what is stored, so the Board works offline like a download does. Given its
 * chat, the Board remembers the artifact: saving it again updates that Board. */
export async function saveToBoards(
  create: CreateBoard,
  teamId: string,
  version: ArtifactVersion,
  sessionId?: string | null,
) {
  if (savingToBoards) return
  savingToBoards = true
  try {
    const file = await exportArtifact(version)
    const board = boardFromArtifact(version.title, file.content)

    if (!board) {
      toast.error(t('This page is too large to save to Boards'))

      return
    }
    const saved = await create(
      teamId,
      sessionId ? { ...board, source: { sessionId, artifactId: version.artifactId } } : board,
    )

    toast.success(saved.updated ? t('Updated its Board') : t('Saved to Boards'), board.title)
    warnMissing(file.missing, board.title)
  } catch (e) {
    toast.apiError(t('Failed to save to Boards'), e)
  } finally {
    savingToBoards = false
  }
}

export async function copySource(version: ArtifactVersion) {
  try {
    await navigator.clipboard.writeText(version.content)
    toast.success(t('Copied'), version.title)
  } catch {
    toast.error(t('Could not copy the artifact'))
  }
}

/** Save the version as one self-contained file named after its title. */
export async function downloadArtifact(version: ArtifactVersion) {
  let file: Awaited<ReturnType<typeof exportArtifact>>

  try {
    // A previewed file saves as it came: inlining would fetch what it links to.
    file = isFilePreviewId(version.artifactId)
      ? {
          content: version.content,
          fileName: artifactFileName(version),
          mimeType: artifactMimeType(version.kind),
          missing: [],
        }
      : await exportArtifact(version)
  } catch {
    toast.error(t('Could not prepare the download'))

    return
  }
  const url = URL.createObjectURL(
    new Blob([file.content], { type: `${file.mimeType};charset=utf-8` }),
  )
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = file.fileName
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  warnMissing(file.missing, file.fileName)
}

/** Copy a link that opens the artifact in Nuphos for anyone who can see its chat. */
export async function copyArtifactLink(url: string) {
  try {
    await navigator.clipboard.writeText(url)
    toast.success(t('Link copied'), t('Teammates who can open this chat will see the artifact.'))
  } catch {
    toast.error(t('Could not copy the link'))
  }
}
