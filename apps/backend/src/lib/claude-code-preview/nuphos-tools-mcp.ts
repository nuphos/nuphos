// The `nuphos-tools` MCP surface: host-control tools that cannot be expressed
// as ordinary domain REST resources (memory, decisions, local Desktop actions,
// channel delivery, …), served to the Claude Code runtime per conversation.
import { createHash } from 'node:crypto'

import { mergeToolHandlers } from './preview-tool-context'
import { resolvePreviewToolContext } from './preview-tool-context-resolve'
import { previewToolModules } from './preview-tools'
import { DISPATCH_INSTRUCTIONS } from './preview-tools/antigravity-dispatcher'

import type { PreviewToolContext, PreviewToolModule } from './preview-tool-context'
import type { McpSurface, ToolHandler } from '@/lib/mcp/protocol'

export { toolModuleFromAiSdkTools } from './preview-tools/ai-sdk-adapter'

const SUB_AGENTS =
  'When the user asks for a sub-agent (in any language), use create_thread, not your ' +
  "runtime's built-in subagent tool, unless they explicitly ask for the built-in one. "

const DECISIONS =
  'When progress needs an answer only the user can provide, use request_user_decision ' +
  'with the question as one short line, its context in `body`, and optional choices; its answer ' +
  'arrives as a new message. That includes a small choice or an offer of a next step. ' +
  'This registers the question in Needs your input; a question written only in chat does not. '

const CALLS =
  'Domain resources use native skills backed by the ' +
  'canonical Nuphos REST API. Every call renders its own card in the Nuphos chat UI — ' +
  'do not re-describe the output in prose beyond what the user needs. Every ' +
  "tool takes a `label`: a 5-12 word summary of this call in the user's " +
  'language, shown as the step title. For save_memory, always pass `scope` ' +
  'explicitly: use `team` for shared infrastructure state or changes, ' +
  'operational decisions, and reusable findings; use `personal` only for ' +
  'user-specific preferences or context.'

export const NUPHOS_TOOLS_INSTRUCTIONS =
  `Nuphos's native tools for this conversation: memory (save_memory / ` +
  `memory_get), charts, artifacts, team-skill authoring, decisions, local Desktop actions, ` +
  `connectors (create_connector / manage_connector), computers from Nuphos on team instabox accounts (list_computers / create_computer / update_computer), Nuphos sub-agents (create_thread / send_message_to_thread / update_task / list_agent_runtimes / set_thread_parent / archive_thread / stop_thread), Nuphos channels (channel_read / channel_post / channel_create / channel_invite / team_directory; to reach a teammate or their Bot, find them with team_directory and open a chat with channel_create), emoji reactions on people's messages (message_react), meetings (meeting_join / meeting_chat / meeting_leave, when set up), and channel delivery. ${
    SUB_AGENTS
  }List yours with list_recent_conversations children:true. ${
    DECISIONS
  }When the user asks for an artifact, a document, or to see HTML, an SVG or a full file ` +
  `rendered, show it with render_artifact; it opens beside the chat. ${CALLS}`

export function nuphosToolsSurface(
  modules: readonly PreviewToolModule[],
  agentRuntime?: string,
): McpSurface {
  return {
    serverName: 'nuphos-tools',
    // Antigravity sees one dispatcher instead of the tools, so it is told how to reach them.
    instructions:
      agentRuntime === 'antigravity'
        ? DISPATCH_INSTRUCTIONS + NUPHOS_TOOLS_INSTRUCTIONS
        : NUPHOS_TOOLS_INSTRUCTIONS,
    toolDefinitions: modules.flatMap((module) => [...module.definitions]),
  }
}

/** Surface + handlers for one conversation's `nuphos-tools` MCP request. */
export async function nuphosToolsMcp(
  ctx: PreviewToolContext,
): Promise<{ surface: McpSurface; tools: Record<string, ToolHandler> }> {
  const modules = await previewToolModules(ctx)

  return {
    surface: nuphosToolsSurface(modules, ctx.agentRuntime),
    tools: mergeToolHandlers(modules, ctx),
  }
}

/**
 * A short hash of the tools' names, descriptions, input schemas and `_meta`: a new
 * parameter on an existing tool counts too, and so does a tool Claude Code must stop
 * deferring, or a reworded description a long session would otherwise never read (#6575).
 * Descriptions carry no per-turn data, so the hash stays put from turn to turn. A deploy that
 * rewords any description therefore respawns every idle agent once, as a schema change does.
 */
export function toolsHash(definitions: readonly unknown[]): string {
  const tools = definitions.map((definition) => {
    const { name, description, inputSchema, _meta } = definition as {
      name: string
      description?: string
      inputSchema?: unknown
      _meta?: unknown
    }
    const tool = [name, description ?? null, inputSchema ?? null]

    return JSON.stringify(_meta ? [...tool, _meta] : tool)
  })

  return createHash('sha256').update(tools.join('\n')).digest('hex').slice(0, 12)
}

/**
 * The conversation's `toolsHash`, declared in the `nuphos-tools` URL. Agents
 * read the tool list only when they start, so the runtime respawns an idle
 * agent, resuming its conversation, when this changes.
 */
export async function nuphosToolsVersion(
  args: Parameters<typeof resolvePreviewToolContext>[0],
): Promise<string | undefined> {
  try {
    const modules = await previewToolModules(await resolvePreviewToolContext(args))

    return toolsHash(nuphosToolsSurface(modules).toolDefinitions)
  } catch {
    return undefined
  }
}
