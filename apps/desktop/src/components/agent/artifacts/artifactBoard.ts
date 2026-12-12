import { t } from '../../../i18n/index.ts'

/** What the Boards API accepts (boardSchema in apps/backend/src/routes/boards.ts). */
const MAX_TITLE = 200

export const MAX_BOARD_HTML = 500_000

/** The Board an exported page becomes, or null when it is too large to store. */
export function boardFromArtifact(
  title: string,
  html: string,
): { title: string; html: string } | null {
  if (html.length > MAX_BOARD_HTML) return null

  return { title: title.trim().slice(0, MAX_TITLE) || t('Untitled'), html }
}
