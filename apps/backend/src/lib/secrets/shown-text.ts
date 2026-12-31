import { redactSignedTokens } from '@/lib/claude-code-preview/signed-token-redaction'
import { isSealedName } from '@/lib/identity/encryption'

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

/**
 * `shownText` for a title or a card's words, which an encrypted team sends as ciphertext. That is
 * kept as it is: by chance it can look like a key, and one changed character leaves it unreadable.
 */
export const shownTitle = async (title: string) =>
  isSealedName(title) ? title : await shownText(title)

type QuestionWords = Partial<
  Pick<InputRequest, 'question' | 'body' | 'options' | 'questions' | 'fields' | 'desktop'>
>

/**
 * The words of a question as its card in the transcript shows them; the answer goes by these.
 * Only a `sealed` card, one of an end-to-end encrypted team, holds words to keep as they are.
 */
export async function shownQuestion(
  { question, body, options, questions, fields, desktop }: QuestionWords,
  sealed: boolean,
): Promise<QuestionWords> {
  const shown = sealed ? shownTitle : shownText

  return {
    ...(question !== undefined && { question: await shown(question) }),
    ...(body !== undefined && { body: await shown(body) }),
    ...(options && { options: await Promise.all(options.map(shown)) }),
    ...(questions && {
      questions: await Promise.all(
        questions.map(async (asked) => ({ ...asked, ...(await shownQuestion(asked, sealed)) })),
      ),
    }),
    ...(fields && {
      fields: await Promise.all(
        fields.map(async (field) => ({ ...field, label: await shown(field.label) })),
      ),
    }),
    ...(desktop && { desktop: { ...desktop, title: await shown(desktop.title) } }),
  }
}
