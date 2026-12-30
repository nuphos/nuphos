// A tool call of an end-to-end encrypted team on the computer that runs it (nuphos/nuphos#7150).
// The agent's computer sealed what the call says for its conversation (tools.ts). It is opened
// here for the tool, and what the tool answers or asks is sealed before it leaves.

import { failed, fitFrame } from '../main/local-runtime/cua-result.ts'

import { envelopes, isEnvelope, newestVersion, openRuns, sealField } from './envelope.ts'
import { at, eachText, openOne } from './turn-seal.ts'

import type { CuaElicitation, CuaToolResult } from '../main/local-runtime/cua-result.ts'
import type { StreamPurpose } from '../main/local-runtime/tunnel-protocol.ts'
import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { Seal } from './turn-seal.ts'
import type { Keys } from './turns.ts'

/** The conversation a call is sealed for, as the backend names it. */
export type SealedFor = { teamId: string; conversationId: string }
type Answer =
  | { t: 'result'; result: CuaToolResult }
  | ({ t: 'elicit'; id: string } & CuaElicitation)
  | { t?: undefined; stdout: string; stderr: string; exitCode: number }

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
  keys: Keys,
): SocketLike {
  const listeners: ((event: SocketEvent) => void)[] = []
  let held: Map<number, Buffer> | undefined
  let inbound = Promise.resolve()
  const key = (version: number) => {
    const one = held?.get(version)

    if (!one) throw new Error('This computer does not hold that version of the team key.')

    return one
  }
  const seal: Seal = (text, field) => {
    const version = Math.max(...(held?.keys() ?? []))

    return sealField(key(version), version, at(bound, field), text)
  }
  const tell = (answer: unknown) => {
    for (const listener of listeners) listener({ data: JSON.stringify(answer) })
  }
  const open = (text: string) =>
    openRuns(text, (run) =>
      envelopes(run)
        .map((one) => openOne(key, bound, one))
        .join(''),
    )

  async function run(data: string) {
    const version = newestVersion(data)

    if (!held || (version && !held.has(version))) held = await keys(bound.teamId, version)
    if (purpose !== 'exec') return stream.send(JSON.stringify(eachText(JSON.parse(data), open)))
    if (!isEnvelope(data)) throw new Error('The command is not sealed.')
    stream.send(open(data))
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
