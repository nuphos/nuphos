// A call an end-to-end encrypted team's agent makes to a computer (nuphos/nuphos#7150). The
// agent's computer seals the whole call for the one computer and tool it is made to, and that
// computer runs what it opens, once. What the server needs to route and show it goes beside it.

import { randomUUID } from 'node:crypto'

import { isEnvelope, openField, sealField } from './envelope.ts'
import { at, eachText, record } from './turn-seal.ts'

import type { Place } from './envelope.ts'
import type { SealedTeams } from './sealed-teams.ts'
import type { Fields } from './turn-seal.ts'
import type { Bound } from './turns.ts'

/** The conversation a call is sealed for, as the backend names it, and the call. */
export type SealedFor = { teamId: string; conversationId: string; call?: string }
/** The team key a call is sealed with. */
type Sealing = Pick<Bound, 'teamId' | 'conversationId' | 'version' | 'key'>
type Call = { id: string; sentAt: number; device: string; tool: string; args: Fields }

/** A computer's tools, and the fields that say what to run, which the approval card shows. */
const RUN = new Map([
  ['local_exec', ['command']],
  ['local_terminal', ['data', 'cwd']],
  ['local_browser', ['url', 'script']],
  ['local_cua', ['code', 'title', 'arguments']],
])
/** The Enter a terminal's input ends with, which the computer that runs it presses. */
const ENTER = /(?:[\r\n]|\\[rn])$/
/** How far apart a call and its run may be: a computer waking up, a person approving, clocks. */
const FRESH_MS = 60 * 60_000

/** Its own place, so no message of the conversation opens as a call. */
const place = (bound: SealedFor): Place => ({ ...at(bound), field: 'call' })

export const runsOnComputer = (tool: string) => RUN.has(tool)

/** Why a computer's tool cannot be called with `args`, if it cannot. */
export function callProblem(args: Fields): string | undefined {
  if (args.fields !== undefined)
    return '`fields` cannot be sealed: leave it out in an encrypted team.'
  if (typeof args.device !== 'string' || !args.device)
    return 'In an encrypted team a call is sealed for one computer: pass its `device`. list_credentials lists them.'

  return undefined
}

/** A whole call to `tool` on `device`, sealed for the one place `bound` names. */
export function sealedCall(bound: Sealing, device: unknown, tool: string, args: Fields): string {
  const call = { id: randomUUID(), sentAt: Date.now(), device, tool, args }

  return sealField(bound.key, bound.version, place(bound), JSON.stringify(call))
}

/** The call's arguments with what they say sealed, and the whole call as its computer opens it. */
export function callSealed(tool: string, args: Fields, turn: Bound): Fields {
  const told = RUN.get(tool) ?? []
  const seal = (text: string, field: string) =>
    sealField(turn.key, turn.version, at(turn, field), text)
  let { data } = args

  while (typeof data === 'string' && ENTER.test(data)) data = data.replace(ENTER, '')
  const said: Fields = { ...args, data }

  return {
    ...said,
    ...Object.fromEntries(told.map((name) => [name, eachText(said[name], seal, name)])),
    call: sealedCall(turn, args.device, tool, said),
  }
}

function readCall(text: string): Call {
  try {
    return record(JSON.parse(text)) as Call
  } catch {
    // In its own words, like every other refusal here.
    throw new Error('It could not be read.')
  }
}

/** The arguments of the call `bound` brings, made to `tool` on this computer; it opens once. */
export function openedCall(
  key: (version: number) => Buffer,
  bound: SealedFor,
  tool: string,
  teams: SealedTeams,
): Fields {
  if (!bound.call || !isEnvelope(bound.call))
    throw new Error('It is not sealed: update Nuphos where it was sent from.')
  const call = readCall(openField(key, place(bound), bound.call))

  if (call.device !== teams.deviceId() || call.tool !== tool)
    throw new Error('It was made to another computer or tool.')
  const age = Math.abs(Date.now() - call.sentAt)

  if (Number.isNaN(age) || age > FRESH_MS)
    throw new Error('It is too old, or the clocks of the two computers differ.')
  if (!teams.first(call.id, 2 * FRESH_MS)) throw new Error('It already ran.')
  teams.remember(bound.teamId)

  return call.args
}
