import { z } from 'zod'

export const BOT_INSTRUCTIONS_LIMIT = 8000

/** A Bot's standing instructions, as the Bot writes them with `update_self` and its owner in Bot details. */
export const botInstructions = z.string().trim().max(BOT_INSTRUCTIONS_LIMIT)
