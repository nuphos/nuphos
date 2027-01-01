// Settings a person gives a computer from another device: a custom provider with its key, or a
// Custom ACP with its environment (nuphos/nuphos#7150). In an end-to-end encrypted team they come
// as one sealed call (computer-call.ts) for this computer, request and agent, and are used once.
// So does what a person answers an agent's sign-in with, such as an API key.

import { buildAtlasError } from '../atlas/error.ts'

import { openedCall } from './computer-call.ts'
import { isEnvelope, keyIn, newestVersion } from './envelope.ts'

import type { SealedTeams } from './sealed-teams.ts'
import type { Rpc } from './turn-frames.ts'
import type { Fields } from './turn-seal.ts'

type Handle = (request: unknown) => Promise<unknown>

/** The requests that bring settings, and the field each brings them in. */
const FIELD = new Map<unknown, string>([
  ['setCustomProvider', 'value'],
  ['checkCustomProvider', 'value'],
  ['setCustomAgent', 'agent'],
])

/** The request that brings the running sign-in of a computer's agent its answer. */
export const SIGN_IN = '_openab/runtime/login/input'

/** That request with the answer as the person gave it, for `agent` of this computer. */
export async function openedAnswer(
  message: Rpc,
  teams: SealedTeams,
  teamId?: string,
  agent?: string,
): Promise<Rpc> {
  const { params } = message
  const text = String((params as Fields | undefined)?.text)
  const given = isEnvelope(text) ? { sealed: text } : { code: text }
  const request = { method: 'answerSignIn', teamId, instanceId: agent }
  const { code } = (await opened(request, given, teams)) as Fields

  return { ...message, params: { ...params, text: code } }
}

/** `handle` given settings as their sender wrote them; ones it may not use change nothing. */
export function withOpenedSettings(handle?: Handle, teams?: SealedTeams): Handle | undefined {
  if (!handle || !teams) return handle

  return async (raw) => {
    const request = (raw ?? {}) as Fields
    const field = FIELD.get(request.method)
    const given = field && (request[field] as Fields | null | undefined)

    // A request that brings none reads or removes them.
    if (!field || !given) return handle(raw)
    const value = await opened(request, given, teams).catch((error: unknown) => {
      const why = error instanceof Error ? error.message : String(error)

      throw buildAtlasError(
        `This computer refused the settings. ${why}`,
        'custom_provider_not_saved',
      )
    })

    return handle({ ...request, [field]: value })
  }
}

async function opened(request: Fields, given: Fields, teams: SealedTeams): Promise<unknown> {
  const teamId = typeof request.teamId === 'string' ? request.teamId : undefined

  if (typeof given.sealed !== 'string' || !teamId) {
    // An agent of this computer works with them in every team, so one that encrypts is enough.
    if (teams.takesPlain()) return given
    throw new Error(
      teams.takesPlain(teamId)
        ? 'This computer also works for an end-to-end encrypted team: give them on the computer.'
        : 'They are not sealed: update Nuphos where they were sent from.',
    )
  }
  const held = await teams.keys(teamId, newestVersion(given.sealed))
  const bound = { teamId, conversationId: teams.deviceId(), call: given.sealed }
  const { agent, value } = openedCall(keyIn(held), bound, String(request.method), teams)

  if (agent !== (request.instanceId ?? request.provider ?? 'custom'))
    throw new Error('They were made for another agent.')

  return value
}
