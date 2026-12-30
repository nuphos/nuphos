import { isEnvelope } from '@/lib/identity/encryption'

import { extractTerminalOutput } from './terminal-output'

import type { TerminalOutputUpdate } from './terminal-output'
import type { TurnTiming } from './turn-timing'

export type { TerminalOutputUpdate } from './terminal-output'
export type { PreviewTextMetadata } from './text-owners'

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
       * its shells-panel entry. Live output rides the run SSE as `tool-output-delta`
       * via `terminalOutput`, not `runtime-state`.
       */
      terminalId?: string
      /**
       * Ephemeral live output from ACP `_meta.terminal_output` (string or `{ data }`)
       * or `_meta.terminal_output_delta` (string or `{ data }`). Streamed over the
       * run SSE, never stored in `runtime_state`, Redis, or MongoDB.
       */
      terminalOutput?: TerminalOutputUpdate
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
    const title = typeof intent === 'string' ? intent.trim() : ''

    // A sealed one would show as ciphertext: a title opens as a title only.
    if (title && !isEnvelope(title)) return title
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
  meta: Record<string, unknown>,
  unwrapped: boolean,
): string | undefined {
  const name = [meta.toolName, payload.name].find(
    (value): value is string => typeof value === 'string' && value !== '',
  )

  if (name !== MCP_WRAPPER || name === meta.toolName) return name

  // It still counts against a title that reads like some tool's id.
  return unwrapped || !String(payload.title).startsWith('mcp__') ? undefined : name
}

/** Whether a call came in Antigravity's `{ ServerName, ToolName, Arguments }`, not Codex's form. */
function inAntigravityForm(input: unknown): boolean {
  return (
    input !== null && typeof input === 'object' && 'Arguments' in input && !('arguments' in input)
  )
}

/** Claude Code's own `_meta` namespace; other providers carry none. */
function claudeCodeMeta(payload: Record<string, unknown>): Record<string, unknown> {
  const meta = payload._meta

  if (!meta || typeof meta !== 'object') return {}
  const claudeCode = (meta as Record<string, unknown>).claudeCode

  return claudeCode && typeof claudeCode === 'object' ? (claudeCode as Record<string, unknown>) : {}
}

export function parseToolUpdate(
  toolCallId: string,
  codexOrClaudeUpdate: Record<string, unknown>,
): PreviewAgentUpdate {
  const updatePayload = asClaudeCodeMcpCall(codexOrClaudeUpdate)
  const contentText = extractToolContentText(updatePayload.content)
  const terminalId = extractTerminalId(updatePayload.content)
  const terminalOutput = extractTerminalOutput(updatePayload)
  const rawTitle = typeof updatePayload.title === 'string' ? updatePayload.title : ''
  const meta = claudeCodeMeta(updatePayload)
  const parentToolUseId =
    typeof meta.parentToolUseId === 'string' && meta.parentToolUseId
      ? meta.parentToolUseId
      : undefined
  const wrapped = updatePayload.title !== codexOrClaudeUpdate.title
  const stated = statedToolName(
    updatePayload,
    meta,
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
    ...(terminalOutput ? { terminalOutput } : {}),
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
