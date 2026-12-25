// Which Nuphos tool a runtime's permission request is about, and how that is known.
import { nuphosToolName, parseToolUpdate } from './preview-agent-update'

import type { OpenAbPermissionRequest } from './openab-acp-session'

/**
 * A call as its own tool update described it: the Nuphos tool it runs, whether that came from
 * the tool's real name rather than a title, and its input.
 */
export type KnownTool = { mcpToolName?: string; toolNamed?: true; input?: unknown }

/**
 * The request's own name decides, then the name its call was announced with (codex-acp asks
 * about an MCP call by its id alone, #5133). A title counts only when neither has a name.
 */
export function requestedNuphosTool(
  toolCall: OpenAbPermissionRequest['toolCall'],
  known?: KnownTool,
): { tool: string | null; named: boolean; input: unknown } {
  const update = parseToolUpdate(toolCall.toolCallId, { ...toolCall })

  if (update.kind !== 'tool') return { tool: null, named: false, input: undefined }
  const input = update.rawInput ?? known?.input
  const asked = nuphosToolName(update.mcpToolId)

  if (update.toolNamed) return { tool: asked, named: true, input }
  if (known?.toolNamed) return { tool: known.mcpToolName ?? null, named: true, input }

  return { tool: asked ?? known?.mcpToolName ?? null, named: false, input }
}
