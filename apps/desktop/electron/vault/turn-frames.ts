// The runtime's JSON-RPC frames as a sealed turn reads them (nuphos/nuphos#7150). What a tool
// answered leaves sealed. A tool's title, its description and its terminal's command can quote
// what the agent was asked, so they go by the tool's kind instead, wherever the runtime names
// them: a tool call, an approval request, and the runtime state it pushes or is asked for. An MCP
// call's own name stays: the backend tells which tool ran by it.

import { sealField } from './envelope.ts'
import { redactTokens } from './turn-redact.ts'

import type { Place } from './envelope.ts'

export type Fields = Record<string, unknown>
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
/** Seals one text of a tool's answer; `key` is the field that holds it. */
export type Seal = (text: string, key: string) => string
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

export const record = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined

const ENDED = new Set(['idle', 'interrupted'])

/**
 * The session no more of whose reply follows: by the answer to its prompt, or for a reply no
 * prompt asked for, by its runtime state.
 */
export function replyOver(message: Rpc | undefined, prompts: Map<unknown, string>) {
  if (!message) return
  if (!message.method) {
    const session = prompts.get(message.id)

    prompts.delete(message.id)

    return session
  }
  const { sessionId, update } = message.params ?? {}

  if (update?.sessionUpdate !== 'runtime_state') return

  return ENDED.has(String(record(update.snapshot)?.state)) ? String(sessionId) : undefined
}

/** Whether a title only names the MCP tool its input names, as Codex and Antigravity send it. */
function namesMcpTool({ title, rawInput }: Fields) {
  const { server, tool, ToolName } = record(rawInput) ?? {}

  return (
    (typeof server === 'string' && typeof tool === 'string' && title === `mcp.${server}.${tool}`) ||
    (typeof ToolName === 'string' && title === `MCP Tool ${ToolName}`)
  )
}

function titled<T>(call: T): T {
  const fields = record(call)

  if (!fields || typeof fields.title !== 'string' || namesMcpTool(fields)) return call

  return { ...fields, title: typeof fields.kind === 'string' ? fields.kind : 'other' } as T
}

function tool(value: unknown) {
  const fields = record(titled(value))

  if (!fields) return value
  const { description: _description, terminal, ...rest } = fields
  const { command: _command, ...shell } = record(terminal) ?? {}

  return terminal ? { ...rest, terminal: shell } : rest
}

const request = (value: unknown) => {
  const fields = record(value)

  return fields?.toolCall ? { ...fields, toolCall: titled(fields.toolCall) } : value
}

/** A background task's name is the command it runs. */
function task(value: unknown) {
  const { name: _name, ...rest } = record(value) ?? {}

  return record(value) ? rest : value
}

/** A list, or a map by id as the runtime keeps it for a client that asks for no snapshots. */
function each(value: unknown, change: (one: unknown) => unknown) {
  if (Array.isArray(value)) return value.map(change)
  const fields = record(value)

  return fields
    ? Object.fromEntries(Object.entries(fields).map(([id, one]) => [id, change(one)]))
    : value
}

/** A runtime state, pushed or asked for, or a request list: its tools go by their kinds. */
export function stateRetitled(value: unknown): unknown {
  const fields = record(value)

  if (!fields) return value
  const { tools, requests, asyncTasks } = fields

  return {
    ...fields,
    ...(tools !== undefined && { tools: each(tools, tool) }),
    ...(requests !== undefined && { requests: each(requests, request) }),
    ...(asyncTasks !== undefined && { asyncTasks: each(asyncTasks, task) }),
  }
}

/** The words a tool's answer is read by before it is opened. They say nothing of what it holds. */
const SHAPE = new Set([
  'type:text',
  'type:content',
  'type:diff',
  'ai.nuphos/toolPresentation:runtime',
])

/** What a tool answered with every text in it sealed; its shape, numbers and flags stay. */
export function answered(value: unknown, seal: Seal, key = ''): unknown {
  if (typeof value === 'string')
    return !value || SHAPE.has(`${key}:${value}`) ? value : seal(value, key)
  if (Array.isArray(value)) return value.map((item) => answered(item, seal))
  const fields = record(value)

  return fields
    ? Object.fromEntries(Object.entries(fields).map(([k, one]) => [k, answered(one, seal, k)]))
    : value
}

/** A tool call's update with its answer sealed. Claude Code repeats it in `_meta`, for no reader. */
function sealedAnswer(update: Update, seal: Seal): Update {
  const { content, rawOutput, _meta } = update
  const { toolResponse: _repeated, ...claudeCode } = record(record(_meta)?.claudeCode) ?? {}

  return {
    ...update,
    ...(Array.isArray(content) && {
      // A terminal block only names its terminal.
      content: content.map((block: unknown) =>
        record(block)?.type === 'terminal' ? block : answered(block, seal),
      ),
    }),
    ...(rawOutput !== undefined && { rawOutput: answered(rawOutput, seal) }),
    ...(_repeated !== undefined && { _meta: { ...record(_meta), claudeCode } }),
  } as Update
}

/** A frame of a sealed turn with every tool it names going by its kind, and its answer sealed. */
export function retitled(
  message: Rpc,
  { key, version }: { key: Buffer; version: number },
  at: Place,
): Rpc {
  const { params = {} } = message
  const { update } = params
  const kind = String(update?.sessionUpdate)
  // Clients open a `title` as a title, and any other text as the conversation's.
  const seal: Seal = (text, field) =>
    sealField(
      key,
      version,
      field === 'title' ? { ...at, kind: 'title', field } : at,
      redactTokens(text),
    )

  if (message.method === 'session/request_permission')
    return { ...message, params: { ...params, toolCall: titled(params.toolCall) } }
  if (message.method !== 'session/update' || !update) return message
  if (kind.startsWith('tool_call'))
    return { ...message, params: { ...params, update: titled(sealedAnswer(update, seal)) } }
  if (kind === 'runtime_state')
    return {
      ...message,
      params: { ...params, update: { ...update, snapshot: stateRetitled(update.snapshot) } },
    }

  return message
}
