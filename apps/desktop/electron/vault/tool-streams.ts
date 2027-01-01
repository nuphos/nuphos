// A tool call of an end-to-end encrypted team on the computer that runs it (nuphos/nuphos#7150).
// The agent's computer sealed the whole call for this one (computer-call.ts). The tool gets what
// opens, never what stands beside it, and what the tool answers or asks is sealed before it leaves.

import { failed, fitFrame } from '../main/local-runtime/cua-result.ts'

import { openedCall } from './computer-call.ts'
import { keyIn, newestVersion, sealField } from './envelope.ts'
import { at, eachText, only } from './turn-seal.ts'

import type { CuaElicitation, CuaToolResult } from '../main/local-runtime/cua-result.ts'
import type { StreamPurpose } from '../main/local-runtime/tunnel-protocol.ts'
import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { SealedFor } from './computer-call.ts'
import type { SealedTeams } from './sealed-teams.ts'
import type { Fields, Seal } from './turn-seal.ts'

type Answer =
  | { t: 'result'; result: CuaToolResult }
  | ({ t: 'elicit'; id: string } & CuaElicitation)
  | { t?: undefined; stdout: string; stderr: string; exitCode: number }

/** The backend's own command: it makes the key that adds this computer to a person's vault. */
const KEYGEN = /^nuphos vault keygen --user \w[\w-]*$/

/** What a tool answered with each text in it sealed; the names and kinds the server reads stay. */
function sealedAnswer(answer: Answer, seal: Seal): unknown {
  if (answer.t === 'elicit') {
    const { message, meta, ...asked } = answer

    // The approval card shows the message as its title, and the apps open its fields by name.
    return { ...asked, message: seal(message, 'title'), meta: eachText(meta, seal) }
  }
  // The agent's computer opens an answer as text, whatever its fields are named (tools.ts).
  const text: Seal = (value) => seal(value, 'text')

  if (answer.t !== 'result') return eachText(answer, text)
  const { content, ...rest } = answer.result
  const parts = (content as Record<string, unknown>[]).map(({ type, mimeType, ...part }) => ({
    type,
    mimeType,
    ...(eachText(part, text) as object),
  }))

  return { t: 'result', result: fitFrame({ ...(eachText(rest, text) as object), content: parts }) }
}

/** `stream` with its call opened and its answers sealed; a call it cannot open never runs. */
export function sealedTool(
  stream: SocketLike,
  purpose: StreamPurpose,
  bound: SealedFor,
  teams: SealedTeams,
): SocketLike {
  const listeners: ((event: SocketEvent) => void)[] = []
  let held: Map<number, Buffer> | undefined
  let called = false
  let inbound = Promise.resolve()
  const key = (version: number) => keyIn(held)(version)
  const seal: Seal = (text, field) => {
    const version = Math.max(...(held?.keys() ?? []))

    return sealField(key(version), version, at(bound, field), text)
  }
  const tell = (answer: unknown) => {
    for (const listener of listeners) listener({ data: JSON.stringify(answer) })
  }

  /** The call as its tool takes it: what was sealed, for the conversation it was sealed for. */
  function told(args: Fields, frame: string): string {
    if (purpose === 'exec') return String(args.command)
    const { conversationId: session, teamId } = bound

    return JSON.stringify({
      ...args,
      // As the backend words them: a terminal's input ends with Enter, a driver's tool takes `{}`.
      ...(typeof args.data === 'string' && { data: `${args.data}\r` }),
      arguments: args.arguments ?? {},
      timeoutMs: args.timeout_ms,
      ...only(JSON.parse(frame), 'turn', 'dock'),
      t: 'call',
      session,
      sessionId: session,
      team: teamId,
      teamId,
    })
  }

  async function run(data: string) {
    // After the call come only a person's answers to what its tool asked.
    if (called)
      return stream.send(
        JSON.stringify({ ...only(JSON.parse(data), 'id', 'accept'), t: 'elicit-reply' }),
      )
    held = await teams.keys(bound.teamId, newestVersion(bound.call ?? ''))
    const args = openedCall(key, bound, `local_${purpose}`, teams)

    called = true
    stream.send(told(args, data))
  }

  function refuse(error: unknown) {
    const reason = `End-to-end encrypted call refused: ${error instanceof Error ? error.message : String(error)}`

    tell(
      purpose === 'exec' || purpose === 'terminal'
        ? { stdout: '', stderr: reason, exitCode: 1 }
        : { t: 'result', result: failed(reason) },
    )
    stream.close()
  }

  stream.addEventListener('message', ({ data }) => {
    try {
      tell(sealedAnswer(JSON.parse(String(data)) as Answer, seal))
    } catch (error) {
      refuse(error)
    }
  })

  return {
    get readyState() {
      return stream.readyState
    },
    send: (data) => {
      inbound = inbound.then(() => run(String(data))).catch(refuse)
    },
    close: (code, reason) => stream.close(code, reason),
    addEventListener: (type, listener) => {
      if (type === 'message') listeners.push(listener)
      else stream.addEventListener(type, listener)
    },
  }
}

/** `stream` for work that came unsealed, or none when it may be for a team that seals its calls. */
export function plainTool(
  stream: SocketLike,
  purpose: StreamPurpose,
  teamId?: string,
  teams?: SealedTeams,
): SocketLike | undefined {
  if (!teams) return stream
  if (teams.takesPlain(teamId)) {
    const listen = stream.addEventListener.bind(stream)

    // Learned while it is open: nothing more leaves.
    stream.addEventListener = (type, listener) =>
      listen(type, (event) => {
        if (type !== 'message' || teams.takesPlain(teamId)) listener(event)
        else stream.close()
      })

    return stream
  }
  if (purpose !== 'exec') return undefined
  const send = stream.send.bind(stream)

  stream.send = (data) => (KEYGEN.test(String(data)) ? send(data) : stream.close())

  return stream
}
