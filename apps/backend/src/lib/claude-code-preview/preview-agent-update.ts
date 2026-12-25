import type { TurnTiming } from './turn-timing'

export type PreviewTextMetadata = {
  messageId?: string
  phase?: 'commentary' | 'final_answer'
}

export type PreviewAgentUpdate =
  | { kind: 'thought'; text: string }
  | { kind: 'steering'; id: string; text: string }
  | {
      kind: 'runtime-state'
      snapshot: import('./runtime-execution-snapshot').SessionExecutionState
    }
  | {
      kind: 'tool'
      toolCallId: string
      title: string
      /** The raw `mcp__<server>__<tool>` id when the call is an MCP tool. */
      mcpToolId?: string
      /** The tool is known by its name or the adapter's own wrapping, not by a title an agent can write. */
      toolNamed?: true
      status: string
      rawInput?: unknown
      rawOutput?: unknown
      contentText?: string
      /** Force the card into the stream even if it was hidden before. */
      revealed?: boolean
      /**
       * The Agent/Task call this step ran inside. Claude Code stamps this on
       * every tool notification a sub-agent produces; absent on main-session
       * steps and on runtimes that never send it.
       */
      parentToolUseId?: string
      /** This call spawned a sub-agent (Claude Code's Agent/Task tool). */
      subagent?: true
      /**
       * From a `ToolCallContent::Terminal` embed (`{type: 'terminal', terminalId}`)
       * on the raw ACP content array — correlates this chat-stream tool card with
       * its shells-panel entry. Live output/status/exit for that terminal ride the
       * `runtime-state` snapshot's `tools[].terminal` (openab#41), not this field.
       */
      terminalId?: string
    }
  // The provider's reported usage for a finished turn. The runtime relays it as
  // a non-schema `turn_usage` session update carrying ACP `PromptResponse.usage`
  // and the agent's `_meta.quota`; the recorder reads them, so both stay `unknown` here.
  | { kind: 'turn-usage'; usage: unknown; quota?: unknown; stopReason?: string }
  // Where a turn's time went, as the Nuphos ACP shim measured it around its agent
  // (`_meta["ai.nuphos/turnTiming"]` on a session_info_update). Logged, never shown.
  | { kind: 'turn-timing'; timing: TurnTiming }

/** What a prompt's sink sees: turn timing is logged on the way and stops there. */
export type ShownAgentUpdate = Exclude<PreviewAgentUpdate, { kind: 'turn-timing' }>

// ACP ToolCallContent: [{ type: 'content', content: { type: 'text', text } }, …]
export function extractToolContentText(content: unknown): string {
  if (!Array.isArray(content)) return ''

  return content
    .map((item) => {
      if (!item || typeof item !== 'object') return ''
      const inner = (item as Record<string, unknown>).content

      if (!inner || typeof inner !== 'object') return ''
      const text = (inner as Record<string, unknown>).text

      return typeof text === 'string' ? text : ''
    })
    .filter(Boolean)
    .join('\n')
}

// Raw Claude Code titles like "select:mcp__nuphos-credentials__get_credential"
// or "mcp__nuphos-credentials__list_credentials" read as noise in the chat;
// render them as "nuphos-credentials: list_credentials" instead.
export function prettifyToolTitle(title: string): string {
  const raw = title.startsWith('select:') ? title.slice('select:'.length) : title

  if (!raw.startsWith('mcp__')) return title
  const rest = raw.slice('mcp__'.length)
  const separator = rest.indexOf('__')

  if (separator <= 0) return title

  return `${rest.slice(0, separator)}: ${rest.slice(separator + 2)}`
}

// ACP ToolCallContent can carry a terminal embed alongside the usual text
// blocks: [{ type: 'terminal', terminalId }, …]. That id is what correlates
// this tool card with the shells-panel entry openab tracks under the same
// toolCallId in its runtime-state snapshot.
function extractTerminalId(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined

  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>

    if (entry.type === 'terminal' && typeof entry.terminalId === 'string' && entry.terminalId)
      return entry.terminalId
  }

  return undefined
}

// MCP calls carry their user-facing intent in the input; prefer it over the
// bare tool name.
function toolTitle(updatePayload: Record<string, unknown>): string {
  const raw = typeof updatePayload.title === 'string' ? updatePayload.title : ''
  const input = updatePayload.rawInput

  if (raw.startsWith('mcp__') && input && typeof input === 'object') {
    const fields = input as Record<string, unknown>
    // Credentials tools carry `description`; the adapted Nuphos tools keep
    // the classic `label` field. Either is the user-facing step title.
    const intent = fields.description ?? fields.label

    if (typeof intent === 'string' && intent.trim()) return intent.trim()
  }

  return prettifyToolTitle(raw)
}

/** Claude Code's deferred-tool lookups are plumbing, not steps the user took. */
export function isToolSearchTitle(title: string): boolean {
  return title.startsWith('select:')
}

const NUPHOS_TOOLS_PREFIX = 'mcp__nuphos-tools__'

/** The classic Nuphos tool name behind a `nuphos-tools` MCP call, else null. */
export function nuphosToolName(mcpToolId: string | undefined): string | null {
  return mcpToolId?.startsWith(NUPHOS_TOOLS_PREFIX)
    ? mcpToolId.slice(NUPHOS_TOOLS_PREFIX.length)
    : null
}

// codex-acp sends an MCP call as `mcp.<server>.<tool>` with its arguments
// wrapped in `{ server, tool, arguments }`, and completes it with the wrapped
// input again but no title. Antigravity loads MCP tools lazily and sends a call as
// `MCP Tool <tool>` wrapped in `{ ServerName, ToolName, Arguments }`. Read both as
// Claude Code's `mcp__<server>__<tool>` with the arguments as its input, so what the
// agent ran is what the unattended rules, the desktop's cards and the step title see.
function asClaudeCodeMcpCall(payload: Record<string, unknown>): Record<string, unknown> {
  const input = payload.rawInput
  const fields = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const codex = 'arguments' in fields
  const server = codex ? fields.server : fields.ServerName
  const tool = codex ? fields.tool : fields.ToolName
  const args = codex ? fields.arguments : fields.Arguments

  if (!(codex || 'Arguments' in fields) || typeof tool !== 'string' || typeof server !== 'string')
    return payload
  if (payload.title === undefined) return { ...payload, rawInput: args ?? {} }
  if (payload.title !== (codex ? `mcp.${server}.${tool}` : `MCP Tool ${tool}`)) return payload

  return { ...payload, title: `mcp__${server}__${tool}`, rawInput: args ?? {} }
}

/** The name Antigravity sends for every MCP call: its wrapper's, whichever tool that runs. */
const MCP_WRAPPER = 'call_mcp_tool'

/** The real name of the tool, which a runtime sends beside a title the agent may have written. */
function statedToolName(
  payload: Record<string, unknown>,
  metaName: unknown,
  unwrapped: boolean,
): string | undefined {
  const name = [metaName, payload.name].find(
    (value): value is string => typeof value === 'string' && value !== '',
  )

  if (name !== MCP_WRAPPER || name === metaName) return name

  // It still counts against a title that reads like some tool's id.
  return unwrapped || !String(payload.title).startsWith('mcp__') ? undefined : name
}

/** Whether a call came in Antigravity's `{ ServerName, ToolName, Arguments }`, not Codex's form. */
function inAntigravityForm(input: unknown): boolean {
  return (
    input !== null && typeof input === 'object' && 'Arguments' in input && !('arguments' in input)
  )
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

/** Claude Code's own `_meta` namespace; other providers carry none. */
const claudeCodeMeta = (payload: Record<string, unknown>) =>
  asRecord(asRecord(payload._meta).claudeCode)

const CODEBUDDY_NAME = 'codebuddy.ai/toolName'
const DEFER_WRAPPER = 'DeferExecuteTool'

// CodeBuddy runs a deferred MCP tool as `DeferExecuteTool` with `{ toolName, params }`. The registered
// id in there names one server. A name with `_` for `-`, as in its direct calls, can be another
// server's (`nuphos_tools`), so it stays as sent and is not read as ours.
function asDeferredCall(payload: Record<string, unknown>): Record<string, unknown> {
  const meta = asRecord(payload._meta)
  const { toolName, params } = asRecord(payload.rawInput)

  if (meta[CODEBUDDY_NAME] !== DEFER_WRAPPER || params === undefined) return payload
  if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) return payload
  const _meta = { ...meta, [CODEBUDDY_NAME]: toolName }

  return { ...payload, title: toolName, rawInput: params, _meta }
}

/** The tool's name where Claude Code or CodeBuddy keeps it, in `_meta`. */
function metaToolName(payload: Record<string, unknown>): unknown {
  const name = claudeCodeMeta(payload).toolName ?? asRecord(payload._meta)[CODEBUDDY_NAME]
  // A finished call repeats only the wrapper's name; the tool it ran is already known.
  const bare = payload.title === undefined && payload.rawInput === undefined

  return name === DEFER_WRAPPER && bare ? undefined : name
}

export function parseToolUpdate(
  toolCallId: string,
  codexOrClaudeUpdate: Record<string, unknown>,
): PreviewAgentUpdate {
  const updatePayload = asClaudeCodeMcpCall(asDeferredCall(codexOrClaudeUpdate))
  const contentText = extractToolContentText(updatePayload.content)
  const terminalId = extractTerminalId(updatePayload.content)
  const rawTitle = typeof updatePayload.title === 'string' ? updatePayload.title : ''
  const meta = claudeCodeMeta(updatePayload)
  const parentToolUseId =
    typeof meta.parentToolUseId === 'string' && meta.parentToolUseId
      ? meta.parentToolUseId
      : undefined
  const wrapped = updatePayload.title !== codexOrClaudeUpdate.title
  const stated = statedToolName(
    updatePayload,
    metaToolName(updatePayload),
    wrapped && inAntigravityForm(codexOrClaudeUpdate.rawInput),
  )
  const toolId = stated ?? rawTitle

  return {
    kind: 'tool',
    toolCallId,
    title: toolTitle(updatePayload),
    ...(toolId.startsWith('mcp__') ? { mcpToolId: toolId } : {}),
    ...(stated !== undefined || wrapped ? { toolNamed: true as const } : {}),
    status: typeof updatePayload.status === 'string' ? updatePayload.status : '',
    ...(updatePayload.rawInput === undefined ? {} : { rawInput: updatePayload.rawInput }),
    ...(updatePayload.rawOutput === undefined ? {} : { rawOutput: updatePayload.rawOutput }),
    ...(contentText ? { contentText } : {}),
    ...(terminalId ? { terminalId } : {}),
    ...(parentToolUseId ? { parentToolUseId } : {}),
    ...(meta.subagent === true ? { subagent: true as const } : {}),
  }
}

/** What a runtime reported about one turn's usage. */
export type TurnUsageReport = Omit<Extract<PreviewAgentUpdate, { kind: 'turn-usage' }>, 'kind'>

/** A `turn_usage` session update, or null when it carries no usage object. */
export function parseTurnUsageUpdate(
  payload: Record<string, unknown>,
): { kind: 'agent'; update: PreviewAgentUpdate } | null {
  return payload.usage && typeof payload.usage === 'object'
    ? {
        kind: 'agent',
        update: {
          kind: 'turn-usage',
          usage: payload.usage,
          ...(payload.quota !== undefined ? { quota: payload.quota } : {}),
          ...(typeof payload.stopReason === 'string' ? { stopReason: payload.stopReason } : {}),
        },
      }
    : null
}

/**
 * Hands a turn-usage update to its sink. False means this update was one and
 * has been handled, so nothing downstream should see it.
 */
export function consumeTurnUsage(
  update: PreviewAgentUpdate,
  onUsage?: (report: TurnUsageReport) => void,
): update is Exclude<PreviewAgentUpdate, { kind: 'turn-usage' }> {
  if (update.kind !== 'turn-usage') return true
  const { kind: _kind, ...report } = update

  onUsage?.(report)

  return false
}
