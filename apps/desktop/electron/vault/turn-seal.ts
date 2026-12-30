// How a sealed turn's tool texts are sealed (nuphos/nuphos#7150): what a tool was given and what
// it answered keep their shape, so the server and the apps find their way in them, and every
// text in them leaves as an envelope.

import { redactTokenShapesSync as redacted } from '../../../backend/src/lib/secrets/scan-sync.ts'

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

/** What a turn's tool texts are sealed with, any key in them redacted first. */
export const sealer =
  (turn: Turn): Seal =>
  (text, field) =>
    sealField(turn.key, turn.version, at(turn, field), redacted(text))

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

/** An image without its picture: that is for the model, no app shows it, and it can be megabytes. */
function unpictured({ data: _data, source: _source, ...rest }: Fields): Fields {
  return rest
}

/**
 * What a tool answered with every text in it sealed; its shape, numbers and flags stay, and so
 * do its fields' names, any key in them redacted.
 */
export function answered(value: unknown, seal: Seal, key = ''): unknown {
  if (typeof value === 'string')
    return !value || SHAPE.has(`${key}:${value}`) ? value : seal(value, key)
  if (Array.isArray(value)) return value.map((item) => answered(item, seal))
  const whole = record(value)

  if (!whole) return value
  const fields = whole.type === 'image' ? unpictured(whole) : whole

  if (!Object.keys(fields).every((name) => NAME.test(name)))
    return seal(JSON.stringify(fields), key)

  return Object.fromEntries(
    Object.entries(fields).map(([k, one]) => [redacted(k), answered(one, seal, k)]),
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
    (TARGETS.has(name) || names.includes(name)) &&
    typeof one === 'string' &&
    NAME.test(one) &&
    redacted(one) === one
  const sealed = answered(value, seal)

  if (!fields || !record(sealed)) return sealed

  return Object.fromEntries(
    Object.entries(sealed as Fields).map(([name, one]) => [
      name,
      name === wrapped ? given(fields[name], seal) : stays(name, fields[name]) ? fields[name] : one,
    ]),
  )
}
