import type { ArtifactVersion } from './artifactPayload'

/** What the Boards API accepts: a title up to 200 characters and a page up to 500,000. */
const MAX_TITLE = 200
export const MAX_BOARD_HTML = 500_000

/** The Board an HTML artifact becomes, or null when its page is too large to store. */
export function boardFromArtifact(
  version: ArtifactVersion,
): { title: string; html: string } | null {
  if (version.content.length > MAX_BOARD_HTML) return null

  return { title: version.title.trim().slice(0, MAX_TITLE) || 'Untitled', html: version.content }
}
