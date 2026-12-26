import { redactTokenShapesSync } from '@/lib/secrets/scan'
import { redactTokenShapesIn } from '@/lib/secrets/scan-value'

import { sanitizeUpstreamErrorText } from './acp-refusal-notice'

export type AgentCommand = { name: string; description: string; hint?: string }

export type SessionExecutionState = {
  state: 'active' | 'idle' | 'dormant' | 'interrupted' | 'unknown' | 'disconnected' | 'unsupported'
  schemaVersion?: number
  phase?: string
  label?: string
  providerState?: string
  providerEpoch?: string | null
  providerDetails?: Record<string, unknown> | null
  asyncTasks?: Record<string, { id: string; name?: string; state: string; toolCallId?: string }>
  automation?: { pending: string[]; running: boolean; error: string | null }
  operation?: string
  requestPending?: boolean
  requests?: {
    waitId: string
    kind: string
    label?: string
    ref?: string
    clientTool?: { toolName: string; input?: unknown; streamId?: string }
    toolCall?: { title: string; input?: unknown }
    createdAt: number
  }[]
  tools?: {
    id: string
    status?: string
    title?: string
    kind?: string
    // Set once openab observes a `ToolCallContent::Terminal` embed on this
    // tool's session/update stream (shells-panel Phase 1: openab#41).
    terminal?: {
      terminalId: string
      command?: string
      output?: string
      status: 'running' | 'exited'
      exit?: { exitCode?: number | null; signal?: string | null }
    }
    /** A desktop the conversation holds on its Box; added by the backend, not openab. */
    desktop?: { display: number; deviceId: string }
  }[]
  actions?: { send: boolean; cancel: boolean; steer: boolean; reply?: boolean }
  /** Its Box runs a desktop pool, so the owner can open the conversation's desktop by hand. */
  canOpenDesktop?: boolean
  /** The agent's own slash commands (ACP `available_commands_update`), as the runtime last saw them. */
  commands?: AgentCommand[]
  /**
   * The channels whose posts started or were steered into the running turn;
   * added by the backend, only while one runs. A channel shows the agent typing
   * only when it is listed, so a turn about anything else shows nothing there.
   */
  channelIds?: string[]
  /** How the runtime's last prompt ended; cleared when it takes the next one. */
  lastOutcome?: unknown
  epoch?: string
  revision?: number
  /** Set when the runtime's snapshot was too large to keep whole: its size. */
  cutFrom?: number
}

function isValidToolTerminal(terminal: unknown): boolean {
  if (!terminal || typeof terminal !== 'object') return false
  const t = terminal as Record<string, unknown>

  if (typeof t.terminalId !== 'string' || !t.terminalId) return false
  if (t.status !== 'running' && t.status !== 'exited') return false
  if (t.command !== undefined && typeof t.command !== 'string') return false
  if (t.output !== undefined && typeof t.output !== 'string') return false

  return t.exit === undefined || (typeof t.exit === 'object' && t.exit !== null)
}

// A malformed `terminal` embed on one tool is that tool's problem, not the
// whole snapshot's: drop just the bad field so unrelated live tools survive.
function sanitizeToolTerminal(tool: Record<string, unknown>): Record<string, unknown> {
  if (tool.terminal === undefined || isValidToolTerminal(tool.terminal)) return tool
  const { terminal: _terminal, ...rest } = tool

  return rest
}

// A snapshot is redacted, stored and listed whole, so the terminal output in
// one is bounded and each terminal keeps its end. One terminal's limit leaves a
// runtime's own cut (16 KiB of the start, a marker, 48 KiB of the end) whole.
const MAX_PER_TERMINAL = 70_000
// Shared by a snapshot's terminals when there are more than four.
const MAX_TERMINAL_OUTPUT = 280_000
// Longer than any key the redaction matches. A cut can split a key and leave a
// part nothing matches, so this much more is redacted and then dropped.
const CUT_MARGIN = 20_000

function endOfOutput(output: string, limit: number): string {
  if (output.length <= limit) return output
  const start = Math.max(0, output.length - limit - CUT_MARGIN)
  const redacted = redactTokenShapesSync(output.slice(start))

  return (
    redacted
      .slice(Math.max(start ? CUT_MARGIN : 0, redacted.length - limit))
      // Half of a split surrogate pair is not valid text for every client.
      .replace(/^[\uDC00-\uDFFF]/, '')
  )
}

// Every schema version's tools, so entries are not assumed to be well formed.
function boundTerminalOutput(tools: unknown) {
  if (!Array.isArray(tools)) return
  const outputs = (tools as ({ terminal?: { output?: unknown } | null } | null)[]).flatMap(
    (tool) =>
      typeof tool?.terminal?.output === 'string' ? [tool.terminal as { output: string }] : [],
  )
  const limit = Math.min(MAX_PER_TERMINAL, Math.floor(MAX_TERMINAL_OUTPUT / outputs.length))

  for (const terminal of outputs) terminal.output = endOfOutput(terminal.output, limit)
}

// The runtime chooses how long its own text is, and a snapshot is redacted,
// stored and listed whole. One over this keeps what says what the session is
// doing and what it is asking, and loses the rest.
const MAX_SNAPSHOT_CHARS = 512 * 1024
const MAX_KEPT_REQUESTS = 20

const short = (value: unknown) => (typeof value === 'string' ? value.slice(0, 200) : undefined)

function keptRequest(value: unknown) {
  const { waitId, kind, label, ref, createdAt, toolCall } = (value ?? {}) as Record<string, unknown>

  return {
    waitId: short(waitId),
    kind: short(kind),
    label: short(label),
    ref: short(ref),
    createdAt: Number(createdAt) || 0,
    // An approval card says so, rather than showing a call with nothing in it.
    ...(toolCall
      ? {
          toolCall: {
            title: short((toolCall as { title?: unknown }).title),
            input: { description: 'Too large to show' },
          },
        }
      : {}),
  }
}

function withinLimit(snapshot: Record<string, unknown>): Record<string, unknown> {
  const { length } = JSON.stringify(snapshot)

  if (length <= MAX_SNAPSHOT_CHARS) return snapshot
  const actions = snapshot.actions as Record<string, unknown> | undefined

  return {
    schemaVersion: snapshot.schemaVersion === 2 ? 2 : undefined,
    state: snapshot.state,
    epoch: short(snapshot.epoch),
    revision: snapshot.revision,
    phase: short(snapshot.phase),
    label: short(snapshot.label),
    providerState: short(snapshot.providerState),
    providerEpoch: short(snapshot.providerEpoch),
    operation: short(snapshot.operation),
    requestPending: snapshot.requestPending === true,
    actions: actions && {
      send: actions.send === true,
      cancel: actions.cancel === true,
      steer: actions.steer === true,
      reply: typeof actions.reply === 'boolean' ? actions.reply : undefined,
    },
    requests: Array.isArray(snapshot.requests)
      ? snapshot.requests.slice(0, MAX_KEPT_REQUESTS).map(keptRequest)
      : undefined,
    tools: [],
    commands: snapshot.commands,
    cutFrom: length,
  }
}

// The list rides on every runtime_state push and in the list cache, so it stays
// small: at most 100 entries of about 360 characters each.
const MAX_COMMANDS = 100
const MAX_DESCRIPTION = 200
const MAX_HINT = 100
// What a client inserts as `/<name> `: no spaces, nothing that could start markup.
const COMMAND_NAME = /^\w[\w:.-]{0,63}$/

// The list is the agent's to define, so it is only shaped here: an unusable or
// repeated entry is dropped and long text is cut, never the whole snapshot.
function sanitizeCommands(value: unknown): AgentCommand[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<string>()

  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || seen.size >= MAX_COMMANDS) return []
    const { name, description, hint } = entry as Record<string, unknown>

    if (typeof name !== 'string' || !COMMAND_NAME.test(name) || seen.has(name)) return []
    seen.add(name)

    return [
      {
        name,
        description: typeof description === 'string' ? description.slice(0, MAX_DESCRIPTION) : '',
        ...(typeof hint === 'string' && hint.trim() ? { hint: hint.slice(0, MAX_HINT) } : {}),
      },
    ]
  })
}

function sanitizeOutcomeValue(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeUpstreamErrorText(value)
  if (Array.isArray(value)) return value.map(sanitizeOutcomeValue)
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, child]) => [
      key,
      sanitizeOutcomeValue(child),
    ]),
  )
}

function sanitizeLastOutcome(value: Record<string, unknown>): void {
  if (value.lastOutcome !== undefined) value.lastOutcome = sanitizeOutcomeValue(value.lastOutcome)
}

export function parseSessionExecutionState(value: Record<string, unknown>): SessionExecutionState {
  if (value.state === 'dormant' && value.schemaVersion !== 2) return { state: 'dormant' }
  if (
    !['active', 'idle', 'dormant', 'interrupted', 'unknown'].includes(String(value.state)) ||
    typeof value.epoch !== 'string' ||
    !value.epoch ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0
  )
    throw new Error('Invalid runtime execution snapshot')

  if (value.schemaVersion === 2) {
    const actions = value.actions as Record<string, unknown> | undefined

    if (
      typeof value.phase !== 'string' ||
      typeof value.label !== 'string' ||
      !actions ||
      ['send', 'cancel', 'steer'].some((key) => typeof actions[key] !== 'boolean') ||
      !Array.isArray(value.tools)
    )
      throw new Error('Invalid runtime lifecycle snapshot')

    value.tools = value.tools.map((tool) => sanitizeToolTerminal(tool as Record<string, unknown>))
  }
  boundTerminalOutput(value.tools)
  const snapshot = withinLimit(value)
  const commands = sanitizeCommands(snapshot.commands)

  if (commands) snapshot.commands = commands
  else delete snapshot.commands
  sanitizeLastOutcome(snapshot)

  // Validate the wire contract, but never reconstruct or own its session state here.
  return snapshot as SessionExecutionState
}

/** The running turn's channels on its snapshot; any other snapshot names none. */
export function withRunChannels<T extends SessionExecutionState>(
  snapshot: T,
  run: { channelIds?: string[] } | null | undefined,
): T {
  const { channelIds: _ignored, ...rest } = snapshot

  return (snapshot.state === 'active' ? { ...rest, channelIds: run?.channelIds ?? [] } : rest) as T
}

/** The state as clients are shown it, any key a tool's command or output holds redacted. */
export const parseShownExecutionState = (value: Record<string, unknown>): SessionExecutionState =>
  redactTokenShapesIn(parseSessionExecutionState(value))
