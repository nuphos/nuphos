// Conversation text in an end-to-end encrypted team (nuphos/nuphos#7148). The main process seals
// what this device sends and opens what it reads, so the renderer never holds the team key.
// A conversation's text is bound to its team and session, as computers seal agent replies: it
// opens in no other team or conversation, though nothing stops reordering within one.

import { redactTokenShapesSync } from '../../../backend/src/lib/secrets/scan-sync.ts'
import { signedIn } from '../account-request.ts'
import { call } from '../atlas/client.ts'
import { atlasErrorInfo } from '../atlas/error.ts'

import { SEALED, UNREADABLE, envelopes, openField, openRuns, sealField } from './envelope.ts'
import { teamKeys } from './team.ts'
import { answered, given } from './turn-seal.ts'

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

/** The turn's text and its tools' answers sealed, if the team encrypts; without the team key it throws, sending nothing. */
export async function sealMessages(
  teamId: string | undefined,
  sessionId: string,
  messages: unknown[],
) {
  if (!teamId || !(await sealsIn(teamId))) return messages
  const held = await keysFor(teamId)
  const version = Math.max(...held.keys())
  const key = held.get(version)

  if (!key) throw new Error('Create the team key first.')
  const seal: Seal = (text, field) => sealField(key, version, place(teamId, sessionId, field), text)
  // An agent may print a key by mistake; what a person wrote reaches the agent as they wrote it.
  const redacted: Seal = (text, field) => seal(redactTokenShapesSync(text), field)

  return messages.map((message) => {
    const { parts, role } = message as { parts?: unknown[]; role?: unknown }

    if (!Array.isArray(parts)) return message

    return {
      ...(message as object),
      parts: parts.map((part) => sealPart(part, role === 'assistant' ? redacted : seal)),
    }
  })
}

/**
 * A transcript upload sealed as turns are. A title made from the history is left out, as the
 * server keeps none in plaintext.
 */
export async function sealTranscript<M>(
  teamId: string | undefined,
  sessionId: string,
  transcript: { title: string; messages: M[] },
) {
  const messages = (await sealMessages(teamId, sessionId, transcript.messages)) as M[]

  return { title: messages === transcript.messages ? transcript.title : '', messages }
}

/**
 * A part's conversation text sealed: its own, a steer's the transcript keeps, or what a tool
 * was given and answered, as the computer that ran the tool sealed it.
 */
function sealPart(part: unknown, seal: Seal) {
  const { type, text, data, input, output, errorText } = part as {
    type?: unknown
    text?: unknown
    data?: { text?: unknown }
    input?: unknown
    output?: unknown
    errorText?: unknown
  }

  if ((type === 'text' || type === 'reasoning') && typeof text === 'string')
    return { ...(part as object), text: seal(text, 'text') }
  if (type === 'data-steering' && typeof data?.text === 'string')
    return { ...(part as object), data: { ...data, text: seal(data.text, 'text') } }
  if (input !== undefined || output !== undefined || errorText !== undefined)
    return {
      ...(part as object),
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
export async function openConversation<T>(teamId: string | undefined, sessionId: string, value: T) {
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

  const at = (key?: string) => place(teamId ?? '', sessionId, key)

  return walk(value, (text, key) =>
    openRuns(text, (run, chatId) => {
      try {
        const from = chatId ? place(teamId ?? '', chatId) : at(key)

        return envelopes(run)
          .map((one) => openField(open, from, one))
          .join('')
      } catch (error) {
        return `${UNREADABLE} ${reason(error, 'It was not sealed for this conversation.')}`
      }
    }),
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
