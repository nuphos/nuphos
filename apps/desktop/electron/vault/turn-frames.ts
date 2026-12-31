// The runtime's JSON-RPC frames as a sealed turn reads them (nuphos/nuphos#7150). What a tool
// was given and answered leaves sealed. A tool's title, its description and its terminal's
// command can quote what the agent was asked, so they go by the tool's kind instead, or by its
// name when it has no kind of its own, wherever the runtime names them: a tool call, an approval
// request, and the runtime state it pushes or is asked for. A title that only names the tool
// stays: the backend tells which tool ran by it.
// Of any other update only what the server reads leaves.

import { redactTokenShapesIn } from '../../../backend/src/lib/secrets/scan-value.ts'

import { answered, given, only, record, unpictured } from './turn-seal.ts'

import type { Fields, Seal } from './turn-seal.ts'

type Update = {
  sessionUpdate?: unknown
  content?: { text?: unknown }
  id?: unknown
  text?: unknown
  [field: string]: unknown
}
type Params = {
  sessionId?: unknown
  prompt?: unknown
  messageId?: unknown
  update?: Update
  _meta?: Fields
  [field: string]: unknown
}
export type Rpc = { id?: unknown; method?: string; params?: Params; [field: string]: unknown }

const CHUNKS = new Set(['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk'])

export function parse(data: string): Rpc | undefined {
  try {
    const value: unknown = JSON.parse(data)

    return value && typeof value === 'object' ? (value as Rpc) : undefined
  } catch {
    return undefined
  }
}

/** The chunk's shape: everything but its text, which chunks of one shape share an envelope for. */
export function chunkShape(message: Rpc): string | undefined {
  const { params = {} } = message
  const { update } = params

  if (message.method !== 'session/update' || !CHUNKS.has(String(update?.sessionUpdate))) return
  if (typeof update?.content?.text !== 'string') return
  const blank = { ...update, content: { ...update.content, text: '' } }

  return JSON.stringify({ ...message, params: { ...params, update: blank } })
}

/** Whether a title only names the tool: by its own name, or as Codex and Antigravity name an MCP one. */
function namesTool({ title, name, rawInput }: Fields, toolName: unknown) {
  const { server, tool, ToolName } = record(rawInput) ?? {}

  return (
    title === name ||
    title === toolName ||
    (typeof server === 'string' && typeof tool === 'string' && title === `mcp.${server}.${tool}`) ||
    (typeof ToolName === 'string' && title === `MCP Tool ${ToolName}`)
  )
}

function titled<T>(call: T, toolName?: unknown): T {
  const fields = record(call)

  if (!fields || typeof fields.title !== 'string' || namesTool(fields, toolName)) return call

  const { kind, name } = fields

  if (typeof kind === 'string' && kind !== 'other') return { ...fields, title: kind } as T

  // Only `name`, which leaves beside the title: the server goes by it before any title, so this
  // one cannot make it allow a call it would have asked about.
  return { ...fields, title: typeof name === 'string' && name ? name : 'other' } as T
}

/** A background task without its name, which is the command it runs. */
const task = (value: unknown) => only(value, 'id', 'state', 'toolCallId')

/** A list, or a map by id as the runtime keeps it for a client that asks for no snapshots. */
function each(value: unknown, change: (one: unknown) => unknown) {
  return Array.isArray(value)
    ? value.map(change)
    : Object.fromEntries(Object.entries(record(value) ?? {}).map(([id, one]) => [id, change(one)]))
}

/** Any key an agent printed by mistake redacted; a text that came sealed is kept. */
const redacted = <T>(value: T): T => redactTokenShapesIn(value as T & object, true)

/** A tool call, or an approval's: its texts sealed, titled as above, what no reader needs left out. */
function call(value: unknown, seal: Seal): Fields {
  const claudeCode = record(record(value)?._meta)?.claudeCode
  const ran = only(claudeCode, 'toolName', 'parentToolUseId', 'subagent')
  // Only what leaves is scanned: a terminal's live output can come whole with each frame, and
  // a picture takes seconds.
  const { content, rawInput, rawOutput, ...named }: Fields = redacted({
    ...only(value, 'sessionUpdate', 'toolCallId', 'title', 'name', 'kind', 'status'),
    ...(unpictured(only(value, 'content', 'rawInput', 'rawOutput')) as Fields),
    ...(claudeCode !== undefined && { _meta: { claudeCode: ran } }),
  })
  const sealed = { ...named, ...(rawInput !== undefined && { rawInput: given(rawInput, seal) }) }

  return {
    // The title is read against the sealed input, so it only keeps a name that stays there too.
    ...titled(sealed, record(record(named._meta)?.claudeCode)?.toolName),
    ...(Array.isArray(content) && {
      // A terminal block only names its terminal.
      content: content.map((block: unknown) =>
        record(block)?.type === 'terminal' ? block : answered(block, seal),
      ),
    }),
    ...(rawOutput !== undefined && { rawOutput: answered(rawOutput, seal) }),
  }
}

/** The end of a terminal's output that still fits the server's limit once sealed. */
function endOf(output: string, terminals: number) {
  const bytes = Buffer.from(output)
  let start = Math.max(0, bytes.length - Math.floor(200_000 / Math.max(terminals, 4)))

  // Never from inside a character.
  while (((bytes[start] ?? 0) & 0xc0) === 0x80) start++

  return bytes.toString('utf-8', start)
}

/** A running tool, by its kind, with the end of what its terminal printed. */
function tool(value: unknown, seal: Seal, terminals: number) {
  const { terminal, ...rest } = only(titled(value), 'id', 'status', 'title', 'kind', 'terminal')
  const output = record(terminal)?.output
  const end = typeof output === 'string' && output !== '' ? endOf(output, terminals) : ''

  return {
    ...rest,
    ...(record(terminal) && {
      terminal: {
        ...only(terminal, 'terminalId', 'status'),
        ...(end && { output: seal(end, '') }),
      },
    }),
  }
}

/** What the server or an app reads of a runtime state, but for what is sealed or shortened below. */
const STATE = [
  ...['schemaVersion', 'epoch', 'revision', 'state', 'phase', 'label', 'operation', 'actions'],
  ...['providerState', 'providerEpoch', 'requestPending', 'requests', 'lastOutcome'],
]
/** The phases whose label is a plan's step or a provider's error; any other is the runtime's own. */
const QUOTED = new Set(['plan', 'retrying', 'resume_failed'])

/**
 * A runtime state, pushed or asked for: its tools go by their kinds, its commands by their names.
 * Its requests are the server's own, kept here for it from approvals that left sealed, so they
 * go back as they are.
 */
export function stateSealed(value: unknown, seal: Seal): unknown {
  const fields = record(redacted(value))

  if (!fields) return value
  const { tools, asyncTasks, phase, label, commands, providerDetails, automation } = fields
  const terminals = Object.values(tools ?? {}).filter((one) => record(one)?.terminal).length

  return {
    ...only(fields, ...STATE),
    ...(QUOTED.has(String(phase)) && { label: answered(label, seal) }),
    ...(record(providerDetails) && { providerDetails: only(providerDetails, 'type') }),
    ...(record(automation) && { automation: only(automation, 'running') }),
    ...(Array.isArray(commands) && { commands: commands.map((one) => only(one, 'name')) }),
    ...(tools !== undefined && { tools: each(tools, (one) => tool(one, seal, terminals)) }),
    ...(asyncTasks !== undefined && { asyncTasks: each(asyncTasks, task) }),
  }
}

/** Updates that hold no conversation text, or whose text is sealed before it gets here. */
const WHOLE = new Set([
  'config_option_update',
  'openab_session_interrupted',
  'steering_message',
  'turn_usage',
  'usage_update',
])

/** What the server reads of a session's own news, with the next prompt it suggests sealed. */
function news(meta: unknown, seal: Seal) {
  const fields = only(meta, 'ai.nuphos/turnTiming', 'ai.nuphos/sessionState')
  const suggested = record(record(meta)?.['ai.nuphos/promptSuggestion'])?.suggestion
  const codex = record(record(meta)?.codex)

  return {
    ...fields,
    ...(typeof suggested === 'string' && {
      'ai.nuphos/promptSuggestion': { suggestion: answered(suggested, seal) },
    }),
    ...(codex && {
      codex: {
        threadStatus: only(codex.threadStatus, 'type'),
        error: only(codex.error, 'willRetry'),
      },
    }),
  }
}

function updateSealed(update: Update, seal: Seal): Update {
  const kind = String(update.sessionUpdate)

  if (WHOLE.has(kind)) return update
  if (kind.startsWith('tool_call')) return call(update, seal)
  if (kind === 'runtime_state')
    return { sessionUpdate: kind, snapshot: stateSealed(update.snapshot, seal) }
  if (kind === 'session_info_update')
    return { sessionUpdate: kind, _meta: news(redacted(update._meta), seal) }

  // A background task goes without its name; anything else, such as a plan, as its kind alone.
  return only(update, 'sessionUpdate', 'asyncTaskId', 'toolCallId', 'state')
}

/**
 * A terminal's live output does not leave. Claude Code sends a command's output only that way, so
 * a call that ends without an answer gets what its terminal printed as its answer.
 */
export function terminalAnswers() {
  const printed = new Map<string, string>()

  return (message: Rpc): Rpc => {
    const { sessionId, update } = message.params ?? {}

    if (update?.sessionUpdate !== 'tool_call_update') return message
    const id = `${String(sessionId)} ${String(update.toolCallId)}`
    const output = record(update._meta)?.terminal_output
    const data = record(output)?.data

    // Text is all of the output so far; an object's is the next part of it.
    if (typeof output === 'string') printed.set(id, output)
    if (typeof data === 'string') printed.set(id, (printed.get(id) ?? '') + data)
    if (update.status !== 'completed' && update.status !== 'failed') return message
    const rawOutput = update.rawOutput ?? printed.get(id)

    printed.delete(id)

    return { ...message, params: { ...message.params, update: { ...update, rawOutput } } }
  }
}

/** A frame of a sealed turn with what it says of the agent's work sealed or left out. */
export function frameSealed(message: Rpc, seal: Seal): Rpc {
  const { params = {} } = message
  const { update, options, toolCall } = params

  if (message.method === 'session/request_permission')
    return {
      ...message,
      params: {
        ...params,
        toolCall: call(toolCall, seal),
        // An option can quote the command it allows; the server picks one by its kind or id.
        ...(Array.isArray(options) && {
          options: options.map((one: unknown) => ({
            ...only(one, 'optionId', 'kind'),
            name: String(record(one)?.kind),
          })),
        }),
      },
    }
  if (message.method !== 'session/update' || !update) return message

  return { ...message, params: { ...params, update: updateSealed(update, seal) } }
}
