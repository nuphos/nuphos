import { DISPATCH_TOOL } from './preview-tools/antigravity-dispatcher'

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

export type TurnTiming = {
  phase: 'first' | 'end'
  model?: string
  firstEventKind?: string
  promptToFirstEventMs?: number
  promptToFirstToolCallMs?: number
  promptToFirstToolRunningMs?: number
  promptToFirstToolResultMs?: number
  turnMs?: number
  retries?: number
  retryMessage?: string
  error?: { name?: string; message?: string; statusCode?: number }
}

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

// The dispatcher's title as Claude Code and Antigravity put it (#5108). Antigravity's
// `mcp_<server>_<tool>` is ambiguous on its own, but no server Nuphos does not send
// can be named `nuphos-tools_…` (the team MCP server routes reserve it).
const DISPATCHER_TITLES = new Set([
  `${NUPHOS_TOOLS_PREFIX}${DISPATCH_TOOL}`,
  `Run mcp_nuphos-tools_${DISPATCH_TOOL}`,
])

// codex-acp sends an MCP call as `mcp.<server>.<tool>` with its arguments
// wrapped in `{ server, tool, arguments }`, and completes it with the wrapped
// input again but no title. Antigravity, which can declare only one tool, runs
// them all through a dispatcher that wraps them the same way, as
// `{ tool, arguments }` (#5108). Read both as Claude Code's
// `mcp__<server>__<tool>` with the arguments as its input, so what the agent
// ran is what the unattended rules, the desktop's cards and the step title see.
function asClaudeCodeMcpCall(payload: Record<string, unknown>): Record<string, unknown> {
  const input = payload.rawInput
  const fields = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const { server, tool, arguments: args } = fields

  // A call without `arguments` only read a schema and ran nothing, so it stays the
  // dispatcher's own call, as does one that names the dispatcher itself.
  if (typeof payload.title === 'string' && DISPATCHER_TITLES.has(payload.title))
    return 'arguments' in fields && typeof tool === 'string' && tool !== DISPATCH_TOOL
      ? { ...payload, title: `${NUPHOS_TOOLS_PREFIX}${tool}`, rawInput: args ?? {} }
      : { ...payload, title: `${NUPHOS_TOOLS_PREFIX}${DISPATCH_TOOL}` }
  if (!('arguments' in fields) || typeof tool !== 'string' || typeof server !== 'string')
    return payload
  if (payload.title === undefined) return { ...payload, rawInput: args ?? {} }
  if (payload.title !== `mcp.${server}.${tool}`) return payload

  return { ...payload, title: `mcp__${server}__${tool}`, rawInput: args ?? {} }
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
  const rawTitle = typeof updatePayload.title === 'string' ? updatePayload.title : ''
  const meta = claudeCodeMeta(updatePayload)
  const parentToolUseId =
    typeof meta.parentToolUseId === 'string' && meta.parentToolUseId
      ? meta.parentToolUseId
      : undefined

  return {
    kind: 'tool',
    toolCallId,
    title: toolTitle(updatePayload),
    ...(rawTitle.startsWith('mcp__') ? { mcpToolId: rawTitle } : {}),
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

const TIMING_MS = [
  'promptToFirstEventMs',
  'promptToFirstToolCallMs',
  'promptToFirstToolRunningMs',
  'promptToFirstToolResultMs',
  'turnMs',
] as const

const text = (value: unknown, max = 200) =>
  typeof value === 'string' && value ? value.slice(0, max) : undefined
const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined

/** The shim's turn timing from a session_info_update's `_meta`, keeping only the fields it defines. */
export function parseTurnTiming(meta: unknown): TurnTiming | null {
  if (!meta || typeof meta !== 'object') return null
  const raw = (meta as Record<string, unknown>)['ai.nuphos/turnTiming']

  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>

  if (value.phase !== 'first' && value.phase !== 'end') return null
  const timing: TurnTiming = { phase: value.phase }
  const model = text(value.model)
  const firstEventKind = text(value.firstEventKind, 64)
  const retries = count(value.retries)
  const retryMessage = text(value.retryMessage)

  if (model) timing.model = model
  if (firstEventKind) timing.firstEventKind = firstEventKind
  for (const key of TIMING_MS) {
    const ms = count(value[key])

    if (ms !== undefined) timing[key] = ms
  }
  if (retries !== undefined) timing.retries = retries
  if (retryMessage) timing.retryMessage = retryMessage
  if (value.error && typeof value.error === 'object') {
    const error = value.error as Record<string, unknown>
    const name = text(error.name, 64)
    const message = text(error.message)
    const statusCode = count(error.statusCode)

    timing.error = {
      ...(name ? { name } : {}),
      ...(message ? { message } : {}),
      ...(statusCode !== undefined ? { statusCode } : {}),
    }
  }

  return timing
}
