// How a sealed turn's tool texts are sealed (nuphos/nuphos#7150): what a tool was given and what
// it answered keep their shape, so the server and the apps find their way in them, and every
// text in them leaves as an envelope.

import {
  FIELD,
  knownSealedParts,
  readable,
} from '../../../backend/src/lib/sealed-transcript-parts.ts'
import { redactTokenShapesIn } from '../../../backend/src/lib/secrets/scan-value.ts'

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

/** Just these fields of `value`, where it has them. */
export function only(value: unknown, ...names: string[]): Fields {
  const fields = record(value) ?? {}

  return Object.fromEntries(names.flatMap((name) => (name in fields ? [[name, fields[name]]] : [])))
}

/** The words a tool's answer is read by before it is opened. They say nothing of what it holds. */
const SHAPE = new Set([
  'type:text',
  'type:content',
  'type:diff',
  'ai.nuphos/toolPresentation:runtime',
])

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
function sealPart(part: Fields, seal: Seal) {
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

/**
 * What the server reads of a message besides its parts. Who wrote it and what it quotes the
 * server keeps itself, and it takes only the id of who is mentioned.
 */
function aboutMessage(message: Fields): Fields {
  const { metadata } = message
  const { mentions } = record(metadata) ?? {}

  return {
    ...only(message, 'id', 'role', 'turnOrigin', 'turnKind'),
    ...(metadata !== undefined && {
      metadata: {
        ...only(metadata, 'turnOrigin', 'turnKind'),
        ...(Array.isArray(mentions) && { mentions: mentions.map((one) => only(one, 'id')) }),
      },
    }),
  }
}

/** A message with its text and what its tools were given and answered sealed. */
export function sealMessage(message: Fields, seal: Seal) {
  const { parts, role } = message

  if (!Array.isArray(parts)) return message

  // An agent may print a key by mistake; what a person wrote reaches the agent as they wrote it.
  const clean =
    role === 'assistant'
      ? parts.map((part) => redactTokenShapesIn(unpictured(part) as object))
      : parts

  return {
    ...aboutMessage(message),
    parts: knownSealedParts(clean.map((one) => sealPart(one, seal))),
  }
}
