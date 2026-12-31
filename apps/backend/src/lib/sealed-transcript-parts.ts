// What an end-to-end encrypted team sends and stores of a transcript's part; Desktop reads this
// too. The server cannot read such a team's content, so anything it does not know the meaning of
// is left out rather than checked.

type Record_ = Record<string, unknown>
type Fields = Record<string, (value: unknown) => boolean>

const text = (value: unknown) => typeof value === 'string'
const flag = (value: unknown) => typeof value === 'boolean'
const given = (value: unknown) => value !== undefined
const number = (value: unknown) => typeof value === 'number'
const time = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)
const oneOf =
  (...values: string[]) =>
  (value: unknown) =>
    values.includes(value as string)

/** Sealed values are listed as `text`: `assertTranscriptSealed` has already held them to it. */
const KNOWN: Record<string, Fields> = {
  text: { text, messageId: text, phase: oneOf('commentary', 'final_answer') },
  reasoning: { text, startedAt: number, completedAt: number },
  'step-start': {},
  'turn-interrupted': {
    id: text,
    reason: oneOf('cancelled', 'timeout', 'error'),
    cause: oneOf('usage_limit', 'auth', 'offline', 'cli'),
    createdAt: time,
    message: text,
  },
  'local-file': { path: text },
  'memory-ingest': {
    id: text,
    sessionId: text,
    kind: oneOf('ok', 'skipped', 'error'),
    createdAt: time,
    text,
  },
}

export const TOOL = /^(dynamic-tool|tool(-.+)?)$/
const TOOL_FIELDS: Fields = {
  toolCallId: text,
  toolName: text,
  state: oneOf(
    'input-streaming',
    'input-available',
    'approval-requested',
    'approval-responded',
    'output-available',
    'output-error',
    'output-denied',
  ),
  startedAt: number,
  completedAt: number,
  parentToolUseId: text,
  subagent: flag,
  input: given,
  output: given,
  errorText: given,
}
const APPROVAL: Fields = { id: text, signature: text, approved: flag, source: oneOf('openab') }

const known = (value: Record_, fields: Fields): Record_ =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([key, holds]) =>
      holds(value[key]) ? [[key, value[key]]] : [],
    ),
  )

/** Only the known fields of each part. One of a type that is not known keeps its type alone, which the server refuses. */
export function knownSealedParts(parts: unknown[]): unknown[] {
  return parts.flatMap((part): unknown[] => {
    const value = part as Record_
    const type = value.type as string

    // Which memories a reply drew on is the server's to say.
    if (type === 'memory-provenance') return []

    if (type === 'data-steering')
      return [
        { type, data: known((value.data ?? {}) as Record_, { id: text, text, upload: given }) },
      ]
    const fields = TOOL.test(type) ? TOOL_FIELDS : (KNOWN[type] ?? {})
    const approval = fields === TOOL_FIELDS && (value.approval as Record_ | undefined)

    return [
      {
        type,
        ...known(value, fields),
        ...(approval && { approval: known(approval, APPROVAL) }),
      },
    ]
  })
}

/** The chat or Task a call is about, which the server checks the call against. */
const TARGETS = new Set(['channelId', 'threadId'])
/** How Codex and Antigravity name the MCP tool a call runs, around its arguments. */
const WRAPPED = [
  ['arguments', 'server', 'tool'],
  ['Arguments', 'ServerName', 'ToolName'],
]
const NAME = /^(ai\.nuphos\/)?[\w$-]{1,64}$/

/** A field's name, with any key in it redacted. Anything else as a key is text, such as a question an answer is kept under. */
export const FIELD = /^(ai\.nuphos\/)?([\w$-]|\[REDACTED:[\w-]{1,64}\]){1,64}$/

/** What of a tool's input is not sealed: the ids and names the server needs, there and in the arguments it wraps. */
export function readable(input: Record_) {
  const [wrapped, ...names] = WRAPPED.find(([args = '']) => args in input) ?? []

  return {
    wrapped,
    stays: (name: string) =>
      (TARGETS.has(name) || names.includes(name)) &&
      typeof input[name] === 'string' &&
      NAME.test(input[name]),
  }
}
