import { z } from 'zod'

import { AppError } from '@/lib/errors'

export const BOT_INSTRUCTIONS_LIMIT = 8000

/** A Bot's standing instructions, as the Bot writes them with `update_self` and its owner in Bot details. */
export const botInstructions = z.string().trim().max(BOT_INSTRUCTIONS_LIMIT)

/** For `update_self`: a thrown error reaches the model as a generic one, so say what to shorten. */
export function refusedRewrite(err: unknown) {
  if (err instanceof AppError) return { error: err.message }
  throw err
}
