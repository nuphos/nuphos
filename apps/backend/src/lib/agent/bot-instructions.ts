import { z } from 'zod'

import { AppError } from '@/lib/errors'

import { BOT_INSTRUCTIONS_LIMIT } from './bot-persona'
import { wordsOf } from './title-schema'

/** A Bot's or group's standing instructions, as an agent or the owner writes them; empty clears them. */
export const botInstructions = z
  .string()
  .trim()
  .refine(
    (text) => !text || wordsOf(BOT_INSTRUCTIONS_LIMIT).safeParse(text).success,
    `Use at most ${String(BOT_INSTRUCTIONS_LIMIT)} characters.`,
  )

/** For `update_self`: a thrown error reaches the model as a generic one, so say what to shorten. */
export function refusedRewrite(err: unknown) {
  if (err instanceof AppError) return { error: err.message }
  throw err
}
