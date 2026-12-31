// Conversation text in an end-to-end encrypted team (nuphos/nuphos#7148). The main process seals
// what this device sends and opens what it reads, so the renderer never holds the team key.
// A conversation's text is bound to its team and session, as computers seal agent replies: it
// opens in no other team or conversation, though nothing stops reordering within one.

import { redactTokenShapesIn } from '../../../backend/src/lib/secrets/scan-value.ts'
import { signedIn } from '../account-request.ts'
import { call } from '../atlas/client.ts'
import { atlasErrorInfo } from '../atlas/error.ts'
import { openNamesWith } from '../conditional-get.ts'

import {
  NAME,
  SEALED,
  UNREADABLE,
  envelopes,
  openField,
  openRuns,
  sealField,
  sealName,
} from './envelope.ts'
import { teamKeys } from './team.ts'
import { answered, given, unpictured } from './turn-seal.ts'

import type { Place } from './envelope.ts'
import type { Seal } from './turn-seal.ts'

const place = (teamId: string, sessionId: string, key?: string): Place =>
  key === 'title'
    ? { teamId, kind: 'title', recordId: sessionId, field: 'title' }
    : { teamId, kind: 'message', recordId: sessionId, field: 'text' }

// Teams known to encrypt: turning it on is one way, so that answer is kept.
const encrypted = new Set<string>()
const keys = new Map<string, Promise<Map<number, Buffer>>>()
const watched = new WeakSet<AbortSignal>()

function load(teamId: string) {
  const loading = teamKeys(teamId)

  keys.set(teamId, loading)
  loading.catch(() => {
    if (keys.get(teamId) === loading) keys.delete(teamId)
  })

  return loading
}

/** The team key's versions, kept until a sign-out or account switch; a newer version refetches once. */
export async function keysFor(teamId: string, version?: number) {
  const { signal } = await signedIn()

  if (!watched.has(signal)) {
    watched.add(signal)
    signal.addEventListener('abort', () => keys.clear(), { once: true })
  }
  const held = await (keys.get(teamId) ?? load(teamId))

  return version === undefined || held.has(version) ? held : load(teamId)
}

async function sealsIn(teamId: string): Promise<boolean> {
  if (encrypted.has(teamId)) return true
  const team = await call<{ encryption?: { state: string } }>(
    'GET',
    `/teams/${encodeURIComponent(teamId)}`,
  )

  if ((team.encryption?.state ?? 'off') === 'off') return false
  encrypted.add(teamId)

  return true
}

/** The team's newest key, if the team encrypts; without the team key it throws. */
async function sealingKey(teamId: string | undefined) {
  if (!teamId || !(await sealsIn(teamId))) return undefined
  const held = await keysFor(teamId)
  const version = Math.max(...held.keys())
  const key = held.get(version)

  if (!key) throw new Error('Create the team key first.')

  return { teamId, version, key }
}

/** The turn's text and its tools' answers sealed, if the team encrypts; without the team key it throws, sending nothing. */
export async function sealMessages(
  teamId: string | undefined,
  sessionId: string,
  messages: unknown[],
) {
  const sealing = await sealingKey(teamId)

  if (!sealing) return messages
  const seal: Seal = (text, field) =>
    sealField(sealing.key, sealing.version, place(sealing.teamId, sessionId, field), text)

  return messages.map((message) => {
    const { parts, role } = message as { parts?: object[]; role?: unknown }

    if (!Array.isArray(parts)) return message

    // An agent may print a key by mistake; what a person wrote reaches the agent as they wrote it.
    const clean =
      role === 'assistant'
        ? parts.map((part) => redactTokenShapesIn(unpictured(part) as object))
        : parts

    return { ...(message as object), parts: clean.map((part) => sealPart(part, seal)) }
  })
}

/** A conversation's title or a Bot's name, sealed if the team encrypts. */
export async function sealTitle(teamId: string | undefined, title: string) {
  const sealing = title ? await sealingKey(teamId) : undefined

  return sealing ? sealName(sealing.key, sealing.version, sealing.teamId, title) : title
}

/** A transcript upload sealed as turns are. A title this device could not open is not sent back. */
export async function sealTranscript<M>(
  teamId: string | undefined,
  sessionId: string,
  transcript: { title: string; messages: M[] },
) {
  const messages = (await sealMessages(teamId, sessionId, transcript.messages)) as M[]

  const title = transcript.title.startsWith(UNREADABLE) ? '' : transcript.title.slice(0, 120)

  return { title: await sealTitle(teamId, title), messages }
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
 * was given and answered, as the computer that ran the tool sealed it. What a memory says is left
 * out: the server keeps that itself.
 */
function sealPart(sent: unknown, seal: Seal) {
  const { memories: _memories, labels: _labels, ...part } = sent as Record<string, unknown>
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

/** Steering text, sealed as the turn's messages are. */
export async function sealText(teamId: string | undefined, sessionId: string, text: string) {
  // A steer with only files has nothing to seal, and an empty envelope would reach the agent.
  if (!text) return text
  const [sealed] = await sealMessages(teamId, sessionId, [{ parts: [{ type: 'text', text }] }])

  return (sealed as { parts: { text: string }[] }).parts[0].text
}

function walk(
  value: unknown,
  visit: (text: string, key?: string) => string,
  key?: string,
): unknown {
  if (typeof value === 'string') return visit(value, key)
  if (Array.isArray(value)) return value.map((item) => walk(item, visit))
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, visit, k)]))
}

function versionsIn(value: unknown): Set<number> {
  const versions = new Set<number>()

  walk(value, (text) => {
    for (const [, , run] of text.matchAll(SEALED))
      for (const one of envelopes(run)) versions.add(Number(one.split('.')[1]))

    return text
  })

  return versions
}

const hasSealed = (value: unknown) => versionsIn(value).size > 0

// Vault errors say what to do; envelope and decipher errors say nothing a person can act on.
function reason(error: unknown, otherwise: string): string {
  const { message } = atlasErrorInfo(error)

  return /team key|vault|device/i.test(message) ? message : otherwise
}

/**
 * Every sealed string in `value` opened for this conversation; a `title` opens as its title. One
 * that cannot open reads as why, never as ciphertext; legacy plaintext passes through.
 */
export function openConversation<T>(teamId: string | undefined, sessionId: string, value: T) {
  return openPlaces(teamId, value, (key, chatId) =>
    chatId ? place(teamId ?? '', chatId) : place(teamId ?? '', sessionId, key),
  )
}

/** The titles and names in an answer of the backend; the conversation text in it stays sealed. */
export function openNames<T>(teamId: string, value: T) {
  return openPlaces(teamId, value, (_, chatId) =>
    chatId === NAME ? place(teamId, NAME) : undefined,
  )
}

openNamesWith(openNames)

/** Each run of envelopes in `value` opened at the place `from` gives it; without one it stays. */
async function openPlaces<T>(
  teamId: string | undefined,
  value: T,
  from: (key?: string, chatId?: string) => Place | undefined,
) {
  const versions = versionsIn(value)

  if (!versions.size) return value
  let held: Map<number, Buffer> | undefined
  let missing = 'It was not sealed for this conversation.'

  try {
    if (teamId) held = await keysFor(teamId, Math.max(...versions))
  } catch (error) {
    missing = reason(error, 'The team key could not be loaded. Try again.')
  }
  const open = (version: number) => {
    const key = held?.get(version)

    if (!key)
      throw new Error(held ? 'This device does not hold that version of the team key.' : missing)

    return key
  }

  const opened = (at: Place, run: string) => {
    try {
      return envelopes(run)
        .map((one) => openField(open, at, one))
        .join('')
    } catch (error) {
      return `${UNREADABLE} ${reason(error, 'It was not sealed for this conversation.')}`
    }
  }

  return walk(value, (text, key) =>
    openRuns(
      text,
      (run, chatId) => {
        const at = from(key, chatId)

        return at ? opened(at, run) : chatId ? `sealed-for:${chatId}:${run}` : run
      },
      // A text without a quote holds no JSON, so a person reads the words as they were typed.
      text.includes('"'),
    ),
  ) as T
}

/**
 * Delivers a turn's frames opened and in order: synchronously until one carries ciphertext,
 * then through a queue, so a later plaintext frame never overtakes it.
 */
export function inOrder(teamId: string | undefined, sessionId: string) {
  let queue: Promise<void> | undefined

  return (value: unknown, deliver: (opened: unknown) => void) => {
    if (!queue && !hasSealed(value)) return deliver(value)
    queue = (queue ?? Promise.resolve())
      .then(() => openConversation(teamId, sessionId, value))
      .then(deliver)
      .catch(() => deliver({ type: 'error', error: UNREADABLE }))
  }
}
