// Whether a team may use a feature, as the deployment's own entitlements service answers it. The
// backend holds no rule of its own: with no service configured, every team may use everything.

import { z } from 'zod'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

const Answer = z.discriminatedUnion('allowed', [
  z.object({ allowed: z.literal(true) }),
  // What the client is told, as the error of a 402.
  z.object({ allowed: z.literal(false), code: z.string(), message: z.string() }),
])

/** The last answer for each team and feature, used while the service can't answer. */
const lastAnswers = new Map<string, z.infer<typeof Answer>>()

/**
 * Throws the service's refusal as a 402. When the service can't answer, its last answer
 * stands; a team never asked about is let in, so an outage takes nothing away.
 */
export async function assertEntitled(teamId: string, feature: 'voice-input') {
  if (!config.entitlementsUrl) return
  const path = `/teams/${teamId}/allowed/${feature}`

  try {
    const response = await fetch(config.entitlementsUrl + path, {
      signal: AbortSignal.timeout(3_000),
    })

    if (!response.ok)
      throw new Error(`The entitlements service answered ${String(response.status)}`)
    lastAnswers.set(path, Answer.parse(await response.json()))
  } catch (error) {
    logEvent('error', 'entitlements.ask_failed', { teamId, feature, error: String(error) })
  }
  const answer = lastAnswers.get(path)

  if (answer?.allowed === false) throw new AppError(402, answer.code, answer.message)
}
