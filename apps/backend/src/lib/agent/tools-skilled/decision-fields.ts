import { z } from 'zod'

import { isSealedName, isSealedTitle } from '@/lib/identity/encryption'

// The fields of request_user_decision and its follow-ups.

/**
 * A question is a card's title in the Inbox and the chat; its context goes in `body`. The
 * title is drawn in full, and 64 keeps it to two lines on the narrowest phone (measured at
 * 22 pt on 335 pt: 32 CJK characters or about 72 Latin ones), so a CJK character counts as two.
 */
export const QUESTION_MAX_WIDTH = 64

const WIDE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u

function questionWidth(text: string): number {
  let width = 0

  // A character outside the BMP (an emoji, a rare CJK ideograph) is a surrogate pair and as wide.
  for (const char of text) width += WIDE.test(char) || char.length > 1 ? 2 : 1

  return width
}

/**
 * A card's words: up to `max` characters, or as many sealed on the agent's computer, 3 bytes each at
 * most, in base64url. A sealed text says nothing of its own length.
 */
export const cardWords = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine(
      (text) => text.length <= (isSealedName(text) ? 4 * max + 100 : max),
      `Use at most ${max.toLocaleString('en-US')} characters.`,
    )

/** The cards that explain themselves: the Connect card and the secure input card. */
const SELF_EXPLAINING = new Set(['credential', 'integration'])

// Undescribed in a card's `questions`, which says what each one is.
const question = z
  .string()
  .trim()
  .min(1)
  .refine(
    (text) => isSealedTitle(text) || questionWidth(text) <= QUESTION_MAX_WIDTH,
    `Keep the question short (at most ${String(QUESTION_MAX_WIDTH)} wide, where a CJK character counts as 2: about 64 Latin or 32 CJK characters) and put the details in \`body\`.`,
  )

export const questionField = question.describe(
  `One short question in the user's language, shown as the card's title; at most ${String(QUESTION_MAX_WIDTH)} wide, where a CJK character counts as 2 (about 64 Latin or 32 CJK characters). Details go in \`body\`.`,
)

export const bodyField = cardWords(8_000).describe(
  'Markdown the user decides from, at most 8,000 characters: the relevant findings, what each choice does, and its risk. Break lines with real line breaks, never the two characters backslash and n.',
)
const options = z.array(cardWords(300)).min(2).max(5)

export const optionsField = options.describe(
  'Two to five concrete choices when the decision has a finite menu, each at most 300 characters.',
)
export const multiSelectField = z
  .boolean()
  .describe('The user may pick any number of the options, not just one.')
const subQuestionField = z
  .object({
    question,
    options: options.optional(),
    multiSelect: z.boolean().optional(),
  })
  .strict()

export const questionsField = z
  .array(subQuestionField)
  .min(2)
  .max(4)
  .describe(
    'Two to four related questions answered together in one card, each with its own options. `question` is then the headline over them.',
  )
export const filesField = z
  .array(z.string().min(1))
  .max(10)
  .describe('Transfer group ids you pushed (e.g. with transfer-push.sh), shown as file cards.')
export const requestIdField = z
  .string()
  .min(1)
  .max(200)
  .describe('The requestId request_user_decision returned.')

/** Every question the user decides without a card of its own has a body to decide from. */
export function bodyRequired(
  input: { category: string; body?: string },
  ctx: z.RefinementCtx,
): void {
  if (!input.body && !SELF_EXPLAINING.has(input.category))
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['body'],
      message:
        "Put what the user needs to decide in `body`; the question is only the card's short title.",
    })
}

export type WrittenQuestion = { question: string; options?: string[]; multiSelect?: boolean }

/**
 * A card's questions written out as markdown after a `---` separator, for
 * clients that draw only `question` and `body`. Each question and option is
 * one line. Desktop and iOS build the same text to find and drop it.
 */
export function writtenQuestions(questions: readonly WrittenQuestion[]): string {
  const line = (text: string) => text.replace(/\s+/g, ' ').trim()
  const list = questions
    .map(({ question, options, multiSelect }, index) =>
      [
        `**${String(index + 1)}. ${line(question)}**${multiSelect ? ' (any number)' : ''}`,
        ...(options ?? []).map((option) => `- ${line(option)}`),
      ].join('\n'),
    )
    .join('\n\n')

  return `\n\n---\n\n${list}`
}
