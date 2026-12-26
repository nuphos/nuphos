import { redactSignedTokens } from '@/lib/claude-code-preview/signed-token-redaction'
import { isEnvelope } from '@/lib/identity/encryption'

import { redactTokenShapes } from './scan'
import { redactTokenShapesIn } from './scan-value'

import type { ExplicitUserDecision } from '@/lib/agent/tools-skilled/types'

/**
 * Text as the transcript stores it, for anything derived from it. Apply before cutting the text,
 * or a cut value goes unrecognized.
 */
export const shownText = (text: string) => redactTokenShapes(redactSignedTokens(text))

/** `shownText` for a title, which an encrypted team sends as ciphertext to keep as it is. */
export const shownTitle = async (title: string) =>
  isEnvelope(title) ? title : await shownText(title)

/** The words of a question as its card in the transcript shows them; the answer goes by these. */
export const shownQuestion = ({
  question,
  body,
  options,
  questions,
}: Partial<ExplicitUserDecision>): Partial<ExplicitUserDecision> =>
  redactTokenShapesIn(
    JSON.parse(
      redactSignedTokens(JSON.stringify({ question, body, options, questions })),
    ) as object,
  )
