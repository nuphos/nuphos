import { z } from 'zod'

import { cutTitle } from '@/lib/identity/encryption'

/** A title a person or an agent gives: 1 to `max` characters, or sealed. */
export const titleOf = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((title) => cutTitle(title, max) === title, {
      message: `Must be at most ${String(max)} characters`,
    })
