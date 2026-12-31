import { ArtifactToolPart } from '../agent/artifacts/ArtifactCard'

import type { OpenLink } from '../agent/panel/LocalUrlChip'
import type { ToolPart } from '../agent/panel/parts'

/** Their cards, under the post's words. */
export function PostArtifacts({
  parts,
  teamId,
  onOpen,
}: {
  parts: ToolPart[]
  teamId: string
  onOpen: OpenLink | undefined
}) {
  return parts.map((part) => (
    <ArtifactToolPart key={part.toolCallId} part={part} now={0} teamId={teamId} onOpen={onOpen} />
  ))
}
