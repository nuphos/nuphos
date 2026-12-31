import { consumeQuota } from '@/lib/download-handoff-rate-limit'
import { AppError } from '@/lib/errors'

export type Quota = (key: string, limit: number, windowSec: number) => Promise<boolean>

/** Fixed window in Redis, or in this process without it. A Redis that cannot answer refuses. */
export const redisQuota: Quota = async (key, limit, windowSeconds) =>
  (await consumeQuota({ key, limit, windowSeconds })) === 'allowed'

/**
 * Codes are guessable only by trying: cap tries per approving user. Every page that looks up or
 * decides a user code shares this key, so a second page is not a second budget.
 */
export async function deviceGuessQuota(userId: string, quota: Quota) {
  if (!(await quota(`device-login:approve:${userId}`, 30, 600))) {
    throw new AppError(429, 'rate_limited', 'Too many attempts; wait a few minutes')
  }
}
