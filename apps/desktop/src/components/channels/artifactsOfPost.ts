import { ARTIFACT_TOOL } from '../agent/artifacts/artifactPayload'
import { fromPersistedMessages } from '../agent/panel/persistence'

import type { AgentPersistedMessage } from '../../api'
import type { ToolPart } from '../agent/panel/parts'

/** The artifacts a post carries: copies of `render_artifact` calls (#9029). */
export function postArtifacts(message: AgentPersistedMessage): ToolPart[] {
  return fromPersistedMessages([message])[0].parts.flatMap((part) =>
    part.type === 'tool' && part.toolName === ARTIFACT_TOOL ? [part] : [],
  )
}
