// How a sealed turn's tool texts are sealed (nuphos/nuphos#7150): what a tool was given and what
// it answered keep their shape, so the server and the apps find their way in them, and every
// text in them leaves as an envelope.

import { openField, sealField } from './envelope.ts'

import type { Place } from './envelope.ts'

export type Fields = Record<string, unknown>
/** Seals one text of a tool's answer; `key` is the field that holds it. */
export type Seal = (text: string, key: string) => string
type Turn = { teamId: string; conversationId: string; key: Buffer; version: number }

/**
 * The place a turn's text is sealed for: its conversation. Clients open a field named `title` as
 * a title, and any other as the conversation's text.
 */
export const at = (
  { teamId, conversationId }: Pick<Turn, 'teamId' | 'conversationId'>,
  field?: string,
): Place => ({
  teamId,
  recordId: conversationId,
  ...(field === 'title' ? { kind: 'title', field } : { kind: 'message', field: 'text' }),
})

/** What a turn's texts are sealed with. Any key in them is redacted before. */
export const sealer =
  (turn: Turn): Seal =>
  (text, field) =>
    sealField(turn.key, turn.version, at(turn, field), text)

/** Opened as what `sealer` seals for `bound`'s conversation: its text, or a field named `title`. */
export function openOne(
  key: (version: number) => Buffer,
  bound: Pick<Turn, 'teamId' | 'conversationId'>,
  one: string,
) {
  try {
    return openField(key, at(bound), one)
  } catch (error) {
    if (error instanceof Error && error.message.includes('team key')) throw error
  }
  try {
    return openField(key, at(bound, 'title'), one)
  } catch (error) {
    throw new Error('Its text was not sealed for this conversation.', { cause: error })
  }
}

export const record = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined

/** `value` with every text in it as `change` gives it. */
export function eachText(value: unknown, change: Seal, key = ''): unknown {
  if (typeof value === 'string') return value && change(value, key)
  if (Array.isArray(value)) return value.map((item) => eachText(item, change))
  const fields = record(value)

  return fields
    ? Object.fromEntries(Object.entries(fields).map(([k, one]) => [k, eachText(one, change, k)]))
    : value
}

/** The words a tool's answer is read by before it is opened. They say nothing of what it holds. */
const SHAPE = new Set([
  'type:text',
  'type:content',
  'type:diff',
  'ai.nuphos/toolPresentation:runtime',
])

/** A field's name. Anything else as a key is text, such as a question an answer is kept under. */
const NAME = /^(ai\.nuphos\/)?[\w$-]{1,64}$/
/** The same, with any key in it redacted. */
const FIELD = /^(ai\.nuphos\/)?([\w$-]|\[REDACTED:[\w-]+\]){1,64}$/

/** Without the pictures of its images: they are for the model, no app shows them, and they can be megabytes. */
export function unpictured(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unpictured)
  const fields = record(value)

  if (!fields) return value
  const { data: _data, source: _source, ...rest } = fields

  return Object.fromEntries(
    Object.entries(fields.type === 'image' ? rest : fields).map(([k, one]) => [k, unpictured(one)]),
  )
}

/**
 * What a tool answered with every text in it sealed; its shape, numbers and flags stay, and so
 * do its fields' names.
 */
export function answered(value: unknown, seal: Seal, key = ''): unknown {
  if (typeof value === 'string')
    return !value || SHAPE.has(`${key}:${value}`) ? value : seal(value, key)
  if (Array.isArray(value)) return value.map((item) => answered(item, seal))
  const fields = record(value)

  if (!fields) return value
  if (!Object.keys(fields).every((name) => FIELD.test(name)))
    return seal(JSON.stringify(fields), key)

  return Object.fromEntries(
    Object.entries(fields).map(([name, one]) => [name, answered(one, seal, name)]),
  )
}

/** The chat or Task a call is about, which the server checks the call against. */
const TARGETS = new Set(['channelId', 'threadId'])
/** How Codex and Antigravity name the MCP tool a call runs, around its arguments. */
const WRAPPED = [
  ['arguments', 'server', 'tool'],
  ['Arguments', 'ServerName', 'ToolName'],
]

/** What a tool was given, sealed as its answer is; the ids and names the server needs stay. */
export function given(value: unknown, seal: Seal): unknown {
  const fields = record(value)
  const [wrapped, ...names] = WRAPPED.find(([args = '']) => fields && args in fields) ?? []
  const stays = (name: string, one: unknown) =>
    (TARGETS.has(name) || names.includes(name)) && typeof one === 'string' && NAME.test(one)
  const sealed = answered(value, seal)

  if (!fields || !record(sealed)) return sealed

  return Object.fromEntries(
    Object.entries(sealed as Fields).map(([name, one]) => [
      name,
      name === wrapped ? given(fields[name], seal) : stays(name, fields[name]) ? fields[name] : one,
    ]),
  )
}
