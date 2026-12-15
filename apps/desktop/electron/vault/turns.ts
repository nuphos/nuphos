// Turns of an end-to-end encrypted team on this computer (nuphos/nuphos#7150). The backend
// relays a turn without reading it: its prompt arrives sealed and is opened here for the agent,
// and the agent's reply is sealed here before it leaves. A turn names its team and conversation
// (`ai.nuphos/e2e`), every envelope in it must open for exactly that place, and an agent session
// stays bound to the first conversation that named it; anything else is refused unopened.
// Sealed text keeps its conversation, not its order: nothing stops reordering within one.

import { openField, sealField } from './envelope.ts'
import { redactTokens, unfinishedToken } from './turn-redact.ts'

import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { Place } from './envelope.ts'

export type Keys = (teamId: string, version?: number) => Promise<Map<number, Buffer>>
type Bound = { teamId: string; conversationId: string; version: number; key: Buffer }
type Update = {
  sessionUpdate?: unknown
  content?: { text?: unknown }
  title?: unknown
  kind?: unknown
}
type Params = {
  sessionId?: unknown
  prompt?: unknown
  _meta?: Record<string, unknown>
  update?: Update
  toolCall?: Update
}
type Rpc = { id?: unknown; method?: string; params?: Params; [field: string]: unknown }
type Held = { message: Rpc; text: string; shape: string; bound: Bound }

/** Envelopes inside other text: each stops where the next `e2e1.` begins. */
const ENVELOPE = /e2e1\.[1-9]\d{0,3}\.(?:(?!e2e1\.)[\w-])+/g
const CHUNKS = new Set(['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk'])
const COALESCE_MS = 100

const at = ({ teamId, conversationId }: Bound): Place => ({
  teamId,
  kind: 'message',
  recordId: conversationId,
  field: 'text',
})

function parse(data: string): Rpc | undefined {
  try {
    const value: unknown = JSON.parse(data)

    return value && typeof value === 'object' ? (value as Rpc) : undefined
  } catch {
    return undefined
  }
}

/** Every envelope in the prompt's text blocks opened for `bound`'s conversation; throws otherwise. */
function opened(prompt: unknown, bound: Bound, keys: Map<number, Buffer>) {
  if (!Array.isArray(prompt)) return prompt
  const key = (version: number) => {
    const held = keys.get(version)

    if (!held) throw new Error('This computer does not hold that version of the team key.')

    return held
  }

  return prompt.map((block: unknown) => {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown }

    return type === 'text' && typeof text === 'string'
      ? {
          ...(block as object),
          text: text.replace(ENVELOPE, (one) => openOne(key, bound, one)),
        }
      : block
  })
}

function openOne(key: (version: number) => Buffer, bound: Bound, one: string) {
  try {
    return openField(key, at(bound), one)
  } catch (error) {
    if (error instanceof Error && error.message.includes('team key')) throw error
    throw new Error('Its text was not sealed for this conversation.', { cause: error })
  }
}

const hasEnvelope = (prompt: unknown) =>
  new RegExp(ENVELOPE.source).test(JSON.stringify(prompt ?? null))

const titled = (call?: Update) =>
  call && typeof call.title === 'string'
    ? { ...call, title: typeof call.kind === 'string' ? call.kind : 'other' }
    : call

/** A tool's title can quote its input, so a sealed turn's tool calls go by their kind instead. */
function retitled(message: Rpc): Rpc {
  const { params = {} } = message

  if (message.method === 'session/request_permission')
    return { ...message, params: { ...params, toolCall: titled(params.toolCall) } }
  if (
    message.method === 'session/update' &&
    String(params.update?.sessionUpdate).startsWith('tool_call')
  )
    return { ...message, params: { ...params, update: titled(params.update) } }

  return message
}

/** A frame of an agent session bound to an encrypted conversation, with that conversation. */
function inTurn(data: unknown, bound: Map<string, Bound>) {
  const message = typeof data === 'string' ? parse(data) : undefined
  const turn = message?.params && bound.get(String(message.params.sessionId))

  return message && turn ? { message, turn } : undefined
}

/** The chunk's shape: everything but its text, which chunks of one shape share an envelope for. */
function chunkShape(message: Rpc): string | undefined {
  const { params = {} } = message
  const { update } = params

  if (message.method !== 'session/update' || !CHUNKS.has(String(update?.sessionUpdate))) return
  if (typeof update?.content?.text !== 'string') return
  const blank = { ...update, content: { ...update.content, text: '' } }

  return JSON.stringify({ ...message, params: { ...params, update: blank } })
}

/**
 * `connect` with every runtime socket it opens sealing its turns. `keys` is the team key's
 * versions; where this computer holds none it throws, and an encrypted turn is refused.
 */
export function sealingTurns<A extends unknown[]>(
  keys: Keys,
  connect: (...args: A) => SocketLike | null,
) {
  const bound = new Map<string, Bound>()

  return (...args: A) => {
    const runtime = connect(...args)

    return runtime && sealedSocket(runtime, keys, bound)
  }
}

function sealedSocket(runtime: SocketLike, keys: Keys, bound: Map<string, Bound>): SocketLike {
  const listeners: ((event: SocketEvent) => void)[] = []
  const deliver = (message: Rpc | string) => {
    const data = typeof message === 'string' ? message : JSON.stringify(message)

    for (const listener of listeners) listener({ data })
  }
  let inbound: Promise<unknown> | undefined

  async function admit(message: Rpc): Promise<Rpc> {
    const params = message.params ?? {}
    const sessionId = String(params.sessionId)
    const named = params._meta?.['ai.nuphos/e2e'] as Partial<Bound> | undefined
    const was = bound.get(sessionId)

    if (message.method === 'session/prompt' && named) {
      const { teamId, conversationId } = named

      if (typeof teamId !== 'string' || typeof conversationId !== 'string')
        throw new Error('The turn does not name its team and conversation.')
      if (was && (was.teamId !== teamId || was.conversationId !== conversationId))
        throw new Error('This agent session belongs to another conversation.')
      const held = await keys(teamId)
      const version = Math.max(...held.keys())
      const key = held.get(version)

      if (!key) throw new Error('This computer holds no team key.')
      const turn = { teamId, conversationId, version, key }
      const prompt = opened(params.prompt, turn, held)

      bound.set(sessionId, turn)

      return { ...message, params: { ...params, prompt } }
    }
    if (was) {
      if (message.method === 'session/prompt')
        throw new Error('The turn does not name its team and conversation.')
      const held = await keys(was.teamId)

      return { ...message, params: { ...params, prompt: opened(params.prompt, was, held) } }
    }
    if (hasEnvelope(params.prompt)) throw new Error('The turn does not name its conversation.')

    return message
  }

  function send(data: string | Uint8Array) {
    const message = typeof data === 'string' ? parse(data) : undefined
    const turn = message?.method === 'session/prompt' || message?.method === '_openab/session/steer'

    if (!inbound && !turn) return runtime.send(data)
    inbound = (inbound ?? Promise.resolve())
      .then(async () => {
        if (!message || !turn) return runtime.send(data)
        const admitted = await admit(message).catch((error: unknown) => refuse(message, error))

        if (admitted) runtime.send(JSON.stringify(admitted))
      })
      // A socket closed under a queued frame; the tunnel reports the close.
      .catch(() => null)
  }
  function refuse(message: Rpc, error: unknown) {
    const reason = error instanceof Error ? error.message : String(error)

    if (message.id !== undefined)
      deliver({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32602, message: `End-to-end encrypted turn refused: ${reason}` },
      })
  }

  // Reply chunks of one shape are held for COALESCE_MS and sealed as one envelope; anything
  // else (a tool call, an approval, the turn's end) first sends what is held.
  let held: Held | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const seal = (one: Held, text: string) => {
    const { key, version } = one.bound
    const update = one.message.params?.update
    const content = { ...update?.content, text: sealField(key, version, at(one.bound), text) }

    deliver({ ...one.message, params: { ...one.message.params, update: { ...update, content } } })
  }
  const flush = (whole: boolean) => {
    clearTimeout(timer)
    timer = undefined
    const one = held

    if (!one) return
    const text = redactTokens(one.text)
    const cut = whole ? text.length : unfinishedToken(text)

    held = cut < text.length ? { ...one, text: text.slice(cut) } : undefined
    if (cut > 0) seal(one, text.slice(0, cut))
  }

  function received(event: SocketEvent) {
    const found = bound.size ? inTurn(event.data, bound) : undefined
    const shape = found && chunkShape(found.message)

    if (!shape) flush(true)
    if (!found) return listeners.forEach((listener) => listener(event))
    if (!shape) return deliver(retitled(found.message))
    const text = String(found.message.params?.update?.content?.text)

    if (held && held.shape !== shape) flush(true)
    if (held) held.text += text
    else held = { message: found.message, text, shape, bound: found.turn }
    timer ??= setTimeout(() => flush(false), COALESCE_MS)
  }
  runtime.addEventListener('message', received)
  // Registered before the tunnel's own close listener, so what is held still goes out.
  runtime.addEventListener('close', () => flush(true))

  return {
    get readyState() {
      return runtime.readyState
    },
    send,
    close: (code, reason) => runtime.close(code, reason),
    ...(runtime.terminate && { terminate: () => runtime.terminate?.() }),
    addEventListener(type, listener) {
      if (type === 'message') listeners.push(listener)
      else runtime.addEventListener(type, listener)
    },
  }
}
