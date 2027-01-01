// Turns of an end-to-end encrypted team on this computer (nuphos/nuphos#7150). The backend
// relays a turn without reading it: its prompt arrives sealed and is opened here for the agent,
// and the agent's reply is sealed here before it leaves. A turn names its team and conversation
// (`ai.nuphos/e2e`), every envelope in it must open for exactly that place, and an agent session
// stays bound to the first conversation that named it; anything else is refused unopened. Only a
// chat's post names its own chat instead, and one that does not open there reads as unreadable.
// Sealed text keeps its conversation, not its order: nothing stops reordering within one. What
// the agent sends with its Nuphos tools is sealed on the way too (tools.ts).

import { redactTokenShapesSync } from '../../../backend/src/lib/secrets/scan-sync.ts'

import { SIGN_IN, openedAnswer } from './device-settings.ts'
import { SEALED, envelopes, keyIn, openPost, openRuns, sealField } from './envelope.ts'
import { ending } from './failure.ts'
import { toolsEndpoint } from './tools.ts'
import { chunkShape, frameSealed, parse, stateSealed, terminalAnswers } from './turn-frames.ts'
import { ended, endsReply, heldReply, isShown } from './turn-reply.ts'
import { at, openOne, sealer } from './turn-seal.ts'

import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { SealedTeams } from './sealed-teams.ts'
import type { Rpc } from './turn-frames.ts'

export type Keys = (teamId: string, version?: number) => Promise<Map<number, Buffer>>
/** A turn's conversation and key, with the conversation above it when the session is a Task's. */
export type Bound = {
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
  const key = keyIn(keys)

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
 * What makes each runtime socket seal its turns. `teams` reads the team key's versions; where this
 * computer holds none it throws, and an encrypted turn is refused. So is a plain one opened for
 * `teamId` once that team's turns came sealed.
 */
export function sealingTurns(teams: SealedTeams) {
  const turns: Turns = { bound: new Map(), steers: new Map(), tools: toolsEndpoint(teams.keys) }

  return (runtime: SocketLike, teamId?: string, agent?: string) =>
    sealedSocket(runtime, teams, turns, teamId, agent)
}

function sealedSocket(
  runtime: SocketLike,
  teams: SealedTeams,
  { bound, steers, tools }: Turns,
  openedFor?: string,
  agent?: string,
): SocketLike {
  const { keys } = teams
  const listeners: ((event: SocketEvent) => void)[] = []
  // This socket's encrypted turns and requests for a bound session's runtime state, by id.
  const asked = new Map<unknown, { method: string; sessionId: string }>()
  const deliver = (message: object | string) => {
    const data = typeof message === 'string' ? message : JSON.stringify(message)

    for (const listener of listeners) listener({ data })
  }
  let inbound: Promise<unknown> | undefined

  async function admit(message: Rpc): Promise<Rpc> {
    if (message.method === SIGN_IN) return openedAnswer(message, teams, openedFor, agent)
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

      teams.remember(teamId)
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
      asked.set(message.id, { method: String(message.method), sessionId })

      return { ...message, params: { ...params, prompt } }
    }
    if (hasEnvelope(params.prompt) || !teams.takesPlain(openedFor))
      throw new Error('The turn does not name its conversation.')

    return message
  }

  function send(data: string | Uint8Array) {
    const message = typeof data === 'string' ? parse(data) : undefined
    const method = String(message?.method)
    const turn = ['session/prompt', '_openab/session/steer', SIGN_IN].includes(method)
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
    const what = message.method === SIGN_IN ? 'Sign-in answer' : 'End-to-end encrypted turn'

    if (message.id !== undefined)
      deliver({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32602, message: `${what} refused: ${reason}` },
      })
  }

  // Each session's reply. Anything but a reply chunk (a tool call, an approval) first sends
  // what is held.
  const replies = new Map<string, ReturnType<typeof heldReply>>()
  const answering = terminalAnswers()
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
    const text = sent ?? sealer(turn)(redactTokenShapesSync(update.text), 'text')

    return { ...message, params: { ...message.params, update: { ...update, text } } }
  }

  /** Any frame but a reply chunk, after what is held; a sealed turn's leaves sealed. */
  function passed(event: SocketEvent, found?: { message: Rpc; turn: Bound }) {
    replies.forEach((reply) => reply.release())
    if (found) {
      const { message, turn } = found
      const { sessionId, update } = message.params ?? {}

      replies.get(String(sessionId))?.before(endsReply(update), isShown(message))

      return deliver(frameSealed(answering(steering(message, turn)), sealer(turn)))
    }
    const answer = asked.size ? parse(String(event.data)) : undefined
    const request = answer && asked.get(answer.id)

    const turn = request && bound.get(request.sessionId)

    if (request && turn) {
      const { method, sessionId } = request
      const seal = sealer(turn)
      const isState = STATE.has(method)

      asked.delete(answer.id)
      replies.get(sessionId)?.before(method === 'session/prompt' || ended(answer.result))

      return deliver({
        ...ending(answer, seal),
        ...(isState && { result: stateSealed(answer.result, seal) }),
      })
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
