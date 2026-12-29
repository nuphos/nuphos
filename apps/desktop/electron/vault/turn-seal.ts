// How a sealed turn's tool texts are sealed (nuphos/nuphos#7150): what a tool was given and what
// it answered keep their shape, so the server and the apps find their way in them, and every
// text in them leaves as an envelope.

import {
  redactFieldSync,
  redactTokenShapesSync as redacted,
} from '../../../backend/src/lib/secrets/scan-sync.ts'

import { openField, sealField } from './envelope.ts'

import type { Place } from './envelope.ts'

export type Fields = Record<string, unknown>
/**
 * Seals one text of a tool's answer; `key` is the field that holds it, and `name` the one it is
 * redacted as: for an item of a list, the field that holds the list.
 */
export type Seal = (text: string, key: string, name?: string) => string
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
  (text, field, name = field) =>
    sealField(turn.key, turn.version, at(turn, field), redactFieldSync(text, name))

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

/** The words a tool's answer is read by before it is opened. They say nothing of what it holds. */
const SHAPE = new Set([
  'type:text',
  'type:content',
  'type:diff',
  'ai.nuphos/toolPresentation:runtime',
])

/** A field's name. Anything else as a key is text, such as a question an answer is kept under. */
const NAME = /^(ai\.nuphos\/)?[\w$-]{1,64}$/

/**
 * What a tool answered with every text in it sealed; its shape, numbers and flags stay, and so
 * do its fields' names, any key in them redacted.
 */
export function answered(value: unknown, seal: Seal, key = '', name = key): unknown {
  if (typeof value === 'string')
    return !value || SHAPE.has(`${key}:${value}`) ? value : seal(value, key, name)
  if (Array.isArray(value)) return value.map((item) => answered(item, seal, '', name))
  const fields = record(value)

  if (!fields) return value
  if (!Object.keys(fields).every((one) => NAME.test(one))) return seal(JSON.stringify(fields), key)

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
