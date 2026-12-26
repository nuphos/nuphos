import { redactSignedTokens } from '@/lib/claude-code-preview/signed-token-redaction'
import { isEnvelope } from '@/lib/identity/encryption'

import { redactTokenShapes } from './scan'

/**
 * Text as the transcript stores it, for anything derived from it. Apply before cutting the text,
 * or a cut value goes unrecognized.
 */
export const shownText = (text: string) => redactTokenShapes(redactSignedTokens(text))

/** `shownText` for a title, which an encrypted team sends as ciphertext to keep as it is. */
export const shownTitle = async (title: string) =>
  isEnvelope(title) ? title : await shownText(title)
