import { z } from 'zod'

import { cutTitle, SEALED_TEXT } from '@/lib/identity/encryption'

/** A title a person or an agent gives: 1 to `max` characters, or sealed. */
export const titleOf = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((title) => cutTitle(title, max) === title, {
      message: `Must be at most ${String(max)} characters`,
    })

/**
 * An agent's words: up to `max` characters, or as many sealed on its computer, 3 bytes each at
 * most, in base64url. A sealed text says nothing of its own length.
 */
export const wordsOf = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine(
      (text) => text.length <= (SEALED_TEXT.test(text) ? 4 * max + 100 : max),
      `Use at most ${max.toLocaleString('en-US')} characters.`,
    )
