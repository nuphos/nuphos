import { redactSignedTokens } from '@/lib/claude-code-preview/signed-token-redaction'
import { redactTokenShapes } from '@/lib/secrets/scan'
import { redactTokenShapesIn } from '@/lib/secrets/scan-value'

import type { ExplicitUserDecision } from '@/lib/agent/tools-skilled/types'

/** Text as the transcript stores it, keys redacted: a copy sent or kept elsewhere shows no more. */
export const shownText = (text: string) => redactTokenShapes(redactSignedTokens(text))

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
