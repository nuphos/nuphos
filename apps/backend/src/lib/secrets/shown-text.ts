import { redactSignedTokens } from '@/lib/claude-code-preview/signed-token-redaction'
import { isSealedTitle } from '@/lib/identity/encryption'

import { redactTokenShapes } from './scan'

import type { InputRequest } from '@/lib/agent/db/pending-decision'

/**
 * Text as the transcript stores it, for anything derived from it. Apply before cutting the text,
 * or a cut value goes unrecognized.
 */
export const shownText = (text: string) => redactTokenShapes(redactSignedTokens(text))

/** `map` applied to every string in a JSON value, property names included. */
export async function mapStrings(
  value: unknown,
  map: (text: string) => Promise<string>,
): Promise<unknown> {
  if (typeof value === 'string') return map(value)
  if (Array.isArray(value)) return Promise.all(value.map((item) => mapStrings(item, map)))
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(async ([key, item]) => [
      await map(key),
      await mapStrings(item, map),
    ])

    return Object.fromEntries(await Promise.all(entries))
  }

  return value
}

/** `shownText` for every string of a JSON document, such as a chat card. */
export const shownJson = async (json: string) =>
  JSON.stringify(await mapStrings(JSON.parse(json), shownText))

/** `shownText` for a title, which an encrypted team sends as ciphertext to keep as it is. */
export const shownTitle = async (title: string) =>
  isSealedTitle(title) ? title : await shownText(title)

type QuestionWords = Partial<
  Pick<InputRequest, 'question' | 'body' | 'options' | 'questions' | 'fields' | 'desktop'>
>

/** The words of a question as its card in the transcript shows them; the answer goes by these. */
export async function shownQuestion({
  question,
  body,
  options,
  questions,
  fields,
  desktop,
}: QuestionWords): Promise<QuestionWords> {
  return {
    ...(question !== undefined && { question: await shownText(question) }),
    ...(body !== undefined && { body: await shownText(body) }),
    ...(options && { options: await Promise.all(options.map(shownText)) }),
    ...(questions && {
      questions: await Promise.all(
        questions.map(async (asked) => ({ ...asked, ...(await shownQuestion(asked)) })),
      ),
    }),
    ...(fields && {
      fields: await Promise.all(
        fields.map(async (field) => ({ ...field, label: await shownText(field.label) })),
      ),
    }),
    ...(desktop && { desktop: { ...desktop, title: await shownText(desktop.title) } }),
  }
}
