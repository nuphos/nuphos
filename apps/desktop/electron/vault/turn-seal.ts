// How a sealed turn's tool texts are sealed (nuphos/nuphos#7150): what a tool was given and what
// it answered keep their shape, so the server and the apps find their way in them, and every
// text in them leaves as an envelope.

import {
  knownSealedParts,
  record,
  sealPart,
} from '../../../backend/src/lib/sealed-transcript-parts.ts'
import { redactTokenShapesIn } from '../../../backend/src/lib/secrets/scan-value.ts'

import { openField, sealField } from './envelope.ts'

import type { Fields, Seal } from '../../../backend/src/lib/sealed-transcript-parts.ts'
import type { Place } from './envelope.ts'

export { answered, given, record } from '../../../backend/src/lib/sealed-transcript-parts.ts'
export type { Fields, Seal }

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
