// Turns of an end-to-end encrypted team on this computer (nuphos/nuphos#7150). The backend
// relays a turn without reading it: its prompt arrives sealed and is opened here for the agent,
// and the agent's reply is sealed here before it leaves. A turn names its team and conversation
// (`ai.nuphos/e2e`), every envelope in it must open for exactly that place, and an agent session
// stays bound to the first conversation that named it; anything else is refused unopened. Only a
// chat's post names its own chat instead, and one that does not open there reads as unreadable.
// Sealed text keeps its conversation, not its order: nothing stops reordering within one. What
// the agent sends with its Nuphos tools is sealed on the way too (tools.ts).

import { SEALED, envelopes, openField, openPost, openRuns, sealField } from './envelope.ts'
import { toolsEndpoint } from './tools.ts'
import { chunkShape, frameSealed, parse, stateSealed } from './turn-frames.ts'
import { ended, heldReply } from './turn-reply.ts'
import { at, sealer } from './turn-seal.ts'

import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { Rpc } from './turn-frames.ts'

export type Keys = (teamId: string, version?: number) => Promise<Map<number, Buffer>>
/** A turn's conversation and key, with the conversation above it when the session is a Task's. */
type Bound = {
  teamId: string
  conversationId: string
  version: number
  key: Buffer
  keys: Map<number, Buffer>
  parentId?: unknown
}
/**
 * Agent sessions bound to their conversation, and each steer's text blocks as they came, by
 * steer id, so the runtime's echo of a steer goes back sealed with the names it was sent with.
 * `tools` points a bound session's Nuphos tools at the endpoint that seals what they send.
 */
type Turns = {
  bound: Map<string, Bound>
  steers: Map<string, Map<string, string>>
  tools: ReturnType<typeof toolsEndpoint>
}

/** Requests whose answer is a runtime state, which names the session's tools. */
const STATE = new Set(['_openab/session/state', '_openab/session/requests'])

/**
 * Every envelope in the prompt's text blocks opened for `bound`'s conversation; throws otherwise.
 * `sealed` gets each opened block's text as it came, so its echo can go back sealed the same way.
 */
function opened(
  prompt: unknown,
  bound: Bound,
  keys: Map<number, Buffer>,
  sealed?: Map<string, string>,
) {
  if (!Array.isArray(prompt)) return prompt
  const key = (version: number) => {
    const held = keys.get(version)

    if (!held) throw new Error('This computer does not hold that version of the team key.')

    return held
  }

  return prompt.map((block: unknown) => {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown }

    if (type !== 'text' || typeof text !== 'string') return block
    const open = openRuns(text, (run, chatId, quoted) => {
      if (chatId) return openPost(keys, bound.teamId, chatId, run)
      const plain = envelopes(run)
        .map((one) => openOne(key, bound, one))
        .join('')

      // What an earlier tool call was given stands in the prompt as JSON.
      return quoted ? JSON.stringify(plain).slice(1, -1) : plain
    })

    sealed?.set(open, text)

    return { ...(block as object), text: open }
  })
}

/** Opened as what `sealer` seals for `bound`'s conversation: its text, or a field named `title`. */
function openOne(key: (version: number) => Buffer, bound: Bound, one: string) {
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

/** A frame of an agent session bound to an encrypted conversation, with that conversation. */
function inTurn(data: unknown, bound: Map<string, Bound>) {
  const message = typeof data === 'string' ? parse(data) : undefined
  const turn = message?.params && bound.get(String(message.params.sessionId))

  return message && turn ? { message, turn } : undefined
}

const hasEnvelope = (prompt: unknown) =>
  Array.isArray(prompt) &&
  prompt.some((block: unknown) => {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown }

    return type === 'text' && typeof text === 'string' && new RegExp(SEALED.source).test(text)
  })

/**
 * `connect` with every runtime socket it opens sealing its turns. `keys` is the team key's
 * versions; where this computer holds none it throws, and an encrypted turn is refused.
 */
export function sealingTurns<A extends unknown[]>(
  keys: Keys,
  connect: (...args: A) => SocketLike | null,
) {
  const turns: Turns = { bound: new Map(), steers: new Map(), tools: toolsEndpoint() }

  return (...args: A) => {
    const runtime = connect(...args)

    return runtime && sealedSocket(runtime, keys, turns)
  }
}

function sealedSocket(
  runtime: SocketLike,
  keys: Keys,
  { bound, steers, tools }: Turns,
): SocketLike {
  const listeners: ((event: SocketEvent) => void)[] = []
  // This socket's encrypted turns and requests for a bound session's runtime state, by id.
  const asked = new Map<unknown, { method: string; sessionId: string }>()
  const deliver = (message: object | string) => {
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
      const { teamId, conversationId, parentId } = named

      if (typeof teamId !== 'string' || typeof conversationId !== 'string')
        throw new Error('The turn does not name its team and conversation.')
      if (was && (was.teamId !== teamId || was.conversationId !== conversationId))
        throw new Error('This agent session belongs to another conversation.')
      const held = await keys(teamId)
      const version = Math.max(...held.keys())
      const key = held.get(version)

      if (!key) throw new Error('This computer holds no team key.')
      const turn = { teamId, conversationId, version, key, keys: held, parentId }
      const prompt = opened(params.prompt, turn, held)
      const meta = await tools(params._meta, sessionId, turn)

      bound.set(sessionId, turn)
      asked.set(message.id, { method: message.method, sessionId })

      return { ...message, params: { ...params, prompt, _meta: meta } }
    }
    if (was) {
      if (message.method === 'session/prompt')
        throw new Error('The turn does not name its team and conversation.')
      const held = await keys(was.teamId)
      const sealed = new Map<string, string>()
      const prompt = opened(params.prompt, was, held, sealed)

      if (typeof params.messageId === 'string') steers.set(params.messageId, sealed)

      return { ...message, params: { ...params, prompt } }
    }
    if (hasEnvelope(params.prompt)) throw new Error('The turn does not name its conversation.')

    return message
  }

  function send(data: string | Uint8Array) {
    const message = typeof data === 'string' ? parse(data) : undefined
    const method = String(message?.method)
    const turn = method === 'session/prompt' || method === '_openab/session/steer'
    const sessionId = String(message?.params?.sessionId)

    if (message && STATE.has(method) && bound.has(sessionId))
      asked.set(message.id, { method, sessionId })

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

  // Each session's reply. Anything but a reply chunk (a tool call, an approval) first sends
  // what is held.
  const replies = new Map<string, ReturnType<typeof heldReply>>()
  const replyOf = (sessionId: string, turn: Bound) => {
    const reply = heldReply((frame, plain) => {
      const { params, ...message } = JSON.parse(frame) as Rpc
      const update = params?.update
      const { key, version } = bound.get(sessionId) ?? turn
      const content = { ...update?.content, text: sealField(key, version, at(turn), plain) }

      deliver({ ...message, params: { ...params, update: { ...update, content } } })
    })

    replies.set(sessionId, reply)

    return reply
  }

  /** The runtime's echo of a steer, sealed as the steer came, or whole when it reads otherwise. */
  function steering(message: Rpc, turn: Bound): Rpc {
    const update = message.params?.update

    if (update?.sessionUpdate !== 'steering_message' || typeof update.text !== 'string')
      return message
    const sent = steers.get(String(update.id))?.get(update.text)

    steers.delete(String(update.id))
    const text = sent ?? sealField(turn.key, turn.version, at(turn), update.text)

    return { ...message, params: { ...message.params, update: { ...update, text } } }
  }

  /** Any frame but a reply chunk, after what is held; a sealed turn's leaves sealed. */
  function passed(event: SocketEvent, found?: { message: Rpc; turn: Bound }) {
    replies.forEach((reply) => reply.release())
    if (found) {
      const { message, turn } = found
      const { sessionId, update } = message.params ?? {}

      replies.get(String(sessionId))?.before(ended(update?.snapshot))

      return deliver(frameSealed(steering(message, turn), sealer(turn)))
    }
    const answer = asked.size ? parse(String(event.data)) : undefined
    const request = answer && asked.get(answer.id)

    const turn = request && bound.get(request.sessionId)

    if (request && turn) {
      const isState = STATE.has(request.method)

      asked.delete(answer.id)
      replies.get(request.sessionId)?.before(!isState || ended(answer.result))
      if (isState) return deliver({ ...answer, result: stateSealed(answer.result, sealer(turn)) })
    }
    listeners.forEach((listener) => listener(event))
  }

  function received(event: SocketEvent) {
    const found = bound.size ? inTurn(event.data, bound) : undefined
    const shape = found && chunkShape(found.message)

    if (!found || !shape) return passed(event, found)
    const { sessionId, update } = found.message.params ?? {}
    const id = String(sessionId)
    const reply = replies.get(id) ?? replyOf(id, found.turn)

    reply.add(String(update?.sessionUpdate), shape, String(update?.content?.text))
  }
  runtime.addEventListener('message', received)
  // Registered before the tunnel's own close listener, so what is held still goes out.
  runtime.addEventListener('close', () => replies.forEach((reply) => reply.before(true)))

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
