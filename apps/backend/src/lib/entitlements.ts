// Whether a team may use a feature, as the deployment's own entitlements service answers it. The
// backend holds no rule of its own: with no service configured, every team may use everything.

import { z } from 'zod'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

// The month's allowance, where there is one: only for showing what is left.
const limitSeconds = z.number().nonnegative().optional()
const Answer = z.discriminatedUnion('allowed', [
  z.object({ allowed: z.literal(true), limitSeconds }),
  // What the client is told, as the error of a 402.
  z.object({ allowed: z.literal(false), code: z.string(), message: z.string(), limitSeconds }),
])

type Feature = 'voice-input' | 'live-voice' | 'meetings'

/** The last answer for each team and feature, used while the service can't answer. */
const lastAnswers = new Map<string, z.infer<typeof Answer>>()

/**
 * Asks the service, telling it how much of a metered feature the team has used this month.
 * When the service can't answer, its last answer stands; a team never asked about is let
 * in, so an outage takes nothing away.
 */
export async function entitlement(
  teamId: string,
  feature: Feature,
  usedSeconds?: number,
): Promise<z.infer<typeof Answer>> {
  if (!config.entitlementsUrl) return { allowed: true }
  const path = `/teams/${teamId}/allowed/${feature}`
  const query = usedSeconds === undefined ? '' : `?usedSeconds=${String(Math.ceil(usedSeconds))}`

  try {
    const response = await fetch(config.entitlementsUrl + path + query, {
      signal: AbortSignal.timeout(3_000),
    })

    if (!response.ok)
      throw new Error(`The entitlements service answered ${String(response.status)}`)
    lastAnswers.set(path, Answer.parse(await response.json()))
  } catch (error) {
    logEvent('error', 'entitlements.ask_failed', { teamId, feature, error: String(error) })
  }

  return lastAnswers.get(path) ?? { allowed: true }
}

/** Throws the service's refusal as a 402. */
export async function assertEntitled(teamId: string, feature: Feature, usedSeconds?: number) {
  const answer = await entitlement(teamId, feature, usedSeconds)

  if (!answer.allowed) throw new AppError(402, answer.code, answer.message)

  return answer
}
