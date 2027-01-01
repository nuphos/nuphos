// What an end-to-end encrypted team sends and stores of a transcript's part; Desktop reads this
// too. The server cannot read such a team's content, so anything it does not know the meaning of
// is left out rather than checked.

export type Fields = Record<string, unknown>
/** Seals one text; `key` is the field that holds it. */
export type Seal = (text: string, key: string) => string
type Known = Record<string, (value: unknown) => boolean>

const text = (value: unknown) => typeof value === 'string'
const flag = (value: unknown) => typeof value === 'boolean'
const present = (value: unknown) => value !== undefined
const number = (value: unknown) => typeof value === 'number'
const time = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)
const oneOf =
  (...values: string[]) =>
  (value: unknown) =>
    values.includes(value as string)

/** Sealed values are listed as `text`: `assertTranscriptSealed` has already held them to it. */
const KNOWN: Record<string, Known> = {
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
const TOOL_FIELDS: Known = {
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
  input: present,
  output: present,
  errorText: present,
}
const APPROVAL: Known = { id: text, signature: text, approved: flag, source: oneOf('openab') }

const known = (value: Fields, fields: Known): Fields =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([key, holds]) =>
      holds(value[key]) ? [[key, value[key]]] : [],
    ),
  )

/** Only the known fields of each part. One of a type that is not known keeps its type alone, which the server refuses. */
export function knownSealedParts(parts: unknown[]): unknown[] {
  return parts.flatMap((part): unknown[] => {
    const value = part as Fields
    const type = value.type as string

    // Which memories a reply drew on is the server's to say.
    if (type === 'memory-provenance') return []

    if (type === 'data-steering')
      return [
        { type, data: known((value.data ?? {}) as Fields, { id: text, text, upload: present }) },
      ]
    const fields = TOOL.test(type) ? TOOL_FIELDS : (KNOWN[type] ?? {})
    const approval = fields === TOOL_FIELDS && (value.approval as Fields | undefined)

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
export function readable(input: Fields) {
  const [wrapped, ...names] = WRAPPED.find(([args = '']) => args in input) ?? []

  return {
    wrapped,
    stays: (name: string) =>
      (TARGETS.has(name) || names.includes(name)) &&
      typeof input[name] === 'string' &&
      NAME.test(input[name]),
  }
}

export const record = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined

/** The words a tool's answer is read by before it is opened. They say nothing of what it holds. */
export const SHAPE = new Set([
  'type:text',
  'type:content',
  'type:diff',
  'ai.nuphos/toolPresentation:runtime',
])

/**
 * What a tool answered with every text in it sealed; its shape, numbers and flags stay, and so
 * do its fields' names. Those of `data` rows, as a chart has, are what it says: they leave as one
 * text.
 */
export function answered(value: unknown, seal: Seal, key = ''): unknown {
  if (typeof value === 'string')
    return !value || SHAPE.has(`${key}:${value}`) ? value : seal(value, key)
  if (Array.isArray(value))
    return key === 'data'
      ? seal(JSON.stringify(value), key)
      : value.map((item) => answered(item, seal))
  const fields = record(value)

  if (!fields) return value
  if (!Object.keys(fields).every((name) => FIELD.test(name)))
    return seal(JSON.stringify(fields), key)

  return Object.fromEntries(
    Object.entries(fields).map(([name, one]) => [name, answered(one, seal, name)]),
  )
}

/** What a tool was given, sealed as its answer is; the ids and names the server needs stay. */
export function given(value: unknown, seal: Seal): unknown {
  const fields = record(value)
  const sealed = answered(value, seal)

  if (!fields || !record(sealed)) return sealed
  const { wrapped, stays } = readable(fields)

  return Object.fromEntries(
    Object.entries(sealed as Fields).map(([name, one]) => [
      name,
      name === wrapped ? given(fields[name], seal) : stays(name) ? fields[name] : one,
    ]),
  )
}

/** The field that holds a part's own words, by its type. */
const WORDS = new Map<unknown, string>([
  ['text', 'text'],
  ['reasoning', 'text'],
  ['memory-ingest', 'text'],
  ['turn-interrupted', 'message'],
  ['local-file', 'path'],
])

/**
 * A part's conversation text sealed: its own, a steer's the transcript keeps, or what a tool
 * was given and answered, as the computer that ran the tool sealed it.
 */
export function sealPart(part: Fields, seal: Seal) {
  const { type, input, output, errorText } = part
  const data = part.data as { text?: unknown } | undefined
  const field = WORDS.get(type)
  const words = field && part[field]

  if (field && typeof words === 'string') return { ...part, [field]: seal(words, 'text') }
  if (type === 'data-steering' && typeof data?.text === 'string')
    return { ...part, data: { ...data, text: seal(data.text, 'text') } }
  if (input !== undefined || output !== undefined || errorText !== undefined)
    return {
      ...part,
      ...(input !== undefined && { input: given(input, seal) }),
      ...(output !== undefined && { output: answered(output, seal) }),
      ...(errorText !== undefined && { errorText: answered(errorText, seal) }),
    }

  return part
}
