// What a failed turn says of itself, as a sealed turn's frames carry it (nuphos/nuphos#7150). The
// server and the apps tell an expired sign-in, a spent usage limit or a full disk apart by words in
// the message, so those stay, and everything around them leaves sealed.

import {
  aroundFailureWords,
  sanitizeUpstreamErrorText,
} from '../../../backend/src/lib/claude-code-preview/failure-words.ts'
import { redactSentenceSync } from '../../../backend/src/lib/secrets/sentence.ts'

import { only, record } from './turn-seal.ts'

import type { Fields, Seal } from './turn-seal.ts'

/** The code the runtime relays an agent's own error under; under any other, the words are its own. */
const RELAYED = -32603

/** A failure's text, sealed but for the words it is told by. */
export const failureText = (text: unknown, seal: Seal): unknown =>
  typeof text === 'string'
    ? aroundFailureWords(redactSentenceSync(text), (words) =>
        seal(sanitizeUpstreamErrorText(words), ''),
      )
    : text

/** An error the runtime answered or ended a turn with, its texts as above. */
export function failed(error: unknown, seal: Seal): unknown {
  const fields = record(error)

  if (fields?.code !== RELAYED) return error
  const told = (value: Fields) => ({
    ...only(value, 'code', 'kind'),
    ...('message' in value && { message: failureText(value.message, seal) }),
  })
  const data = record(fields.data)

  return { ...told(fields), ...(data && { data: told(data) }) }
}

/** How a turn or a steer ended: with an error, or with a result of which only these are read. */
export function ending(fields: Fields, seal: Seal): Fields {
  return {
    ...fields,
    ...('error' in fields && { error: failed(fields.error, seal) }),
    ...(record(fields.result) && {
      result: only(fields.result, 'stopReason', 'outcome', 'reason'),
    }),
  }
}
