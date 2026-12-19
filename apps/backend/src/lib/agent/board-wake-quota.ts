import { consumePairQuota } from '@/lib/download-handoff-rate-limit'
import { AppError } from '@/lib/errors'

/** A wake starts a whole Bot turn, so a person and a Bot each get a small number of them. */
export const WAKES_PER_MEMBER = { limit: 10, windowSeconds: 5 * 60 }
export const WAKES_PER_BOT = { limit: 60, windowSeconds: 60 * 60 }

export async function consumeBoardWakeQuota(teamId: string, actorId: string, botId: string) {
  const result = await consumePairQuota(
    { key: `board-wake:member:${teamId}:${actorId}`, ...WAKES_PER_MEMBER },
    { key: `board-wake:bot:${teamId}:${botId}`, ...WAKES_PER_BOT },
  )

  if (result === 'limited')
    throw new AppError(429, 'rate_limited', 'Too many Bot wakes. Try again in a few minutes.')
  if (result === 'unavailable')
    throw new AppError(503, 'board_wake_unavailable', 'Bot wakes are unavailable. Try again.')
}
