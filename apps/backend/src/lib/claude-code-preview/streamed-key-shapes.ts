import { redactArrivingShapes, shapeGoesOn, shownContext } from '@/lib/secrets/arriving'
import { redactTokenShapesSync } from '@/lib/secrets/scan'
import { withoutHidden } from '@/lib/secrets/scan-view'

import { commonPrefix, textOwners } from './text-owners'

import type { PreviewTextMetadata } from './preview-agent-update'
import type { EmitText } from './text-owners'

// Held text that reads as words, or as no more than a key's first letters: `sk-learn`, `phx`.
const WORDS = /^[a-z_](?:[A-Z]?[a-z_]|-(?!-))*$/
const FIRST_LETTERS = /^A[KS]?I?A?$/
const NEW_WORD = /^[A-Z][a-z]+(?:[A-Z][a-z]{2,})*$/
const NOT_IN_KEY = /[^\w+/=-]/
const RUN = /^[\w+/=-]*/
// A key's random part has a digit well before this.
const UNDECIDED_CHARS = 64
// The most text that waits for it, with the invisible characters among them, as for any key.
const UNDECIDED_RAW_CHARS = 8192

/** Whether `held`, the end of `text`, reads as words and not as the random part of a key. */
function readsAsWords(text: string, held: string): boolean {
  const run = withoutHidden(text).split(NOT_IN_KEY).at(-1) ?? ''
  const end = withoutHidden(held)

  return end !== '' && end.length <= run.length && (WORDS.test(run) || FIRST_LETTERS.test(run))
}

/** Replaces the known key shapes in text that arrives in pieces, before they are sent. */
export function streamedKeyShapes(emit: EmitText) {
  const owners = textOwners(emit)
  // The last characters already sent: a key's name, or its first letter, may be in them.
  let sent = ''
  let held = ''
  let messageId: string | undefined
  // Something else came after the last text, so the next piece starts afresh.
  let interrupted = false
  // Whether `sent` ends in words that were sent early, so only a key's random part joins them.
  let early = false

  const forget = () => {
    sent = ''
    early = false
  }
  // A key without a digit is told from words by being complete.
  const endsKey = (next: string) => !redactTokenShapesSync(sent + next).startsWith(sent)
  const flush = () => {
    if (early && !endsKey(held)) forget()
    early = false
    const raw = sent + held
    const all = redactTokenShapesSync(raw)
    const context = commonPrefix(sent, all)
    const safe = held ? all.slice(context.length) : ''

    if (all !== raw) owners.replace(safe.length, context !== sent)
    held = ''
    sent = ''
    owners.consume(safe)
  }

  /** Sends what is held as it is. What follows may still go on with it. */
  const showHeld = () => {
    sent = shownContext(sent + held)
    owners.consume(held)
    held = ''
  }

  // Words do not wait for what comes after a tool call or in another message. A whole key does.
  const boundary = () => {
    if (interrupted) return
    interrupted = true
    const text = sent + held

    if (readsAsWords(text, held) && redactTokenShapesSync(text) === text) {
      showHeld()
      early = true
    } else if (early && NEW_WORD.test(held) && !endsKey(held)) flush()
  }
  /** Whether `next`, after words that were sent early, is too short to tell a key from a word. */
  const undecided = (next: string): boolean => {
    const seen = withoutHidden(next)
    const run = RUN.exec(seen)?.[0] ?? ''

    if (/\d/.test(run)) early = false
    else if (run.length < seen.length || run.length > UNDECIDED_CHARS) {
      if (endsKey(next)) early = false
      else forget()
    } else if (next.length > UNDECIDED_RAW_CHARS && endsKey(next)) early = false

    return early
  }

  return {
    flush,
    boundary,
    push(text: string, metadata?: PreviewTextMetadata) {
      if (!text) return
      if (metadata?.messageId !== messageId) boundary()
      // The end of one message says nothing about where a word in the next one begins.
      // Invisible characters alone do not begin it.
      if (interrupted && withoutHidden(text)) {
        if (!shapeGoesOn(sent + held, text)) flush()
        interrupted = false
      }
      messageId = metadata?.messageId
      owners.add(text.length, metadata)
      if (early && undecided(held + text)) {
        held += text
        if (held.length > UNDECIDED_RAW_CHARS) showHeld()

        return
      }

      const raw = sent + held + text
      const { text: all, pending } = redactArrivingShapes(raw)
      // Shorter than `sent` when a key that began in it was just replaced.
      const context = commonPrefix(sent, all)
      const fresh = all.slice(context.length)
      const cut = Math.max(0, pending - context.length)

      if (all !== raw) owners.replace(fresh.length, context !== sent)
      held = fresh.slice(cut)
      if (cut > 0) {
        owners.consume(fresh.slice(0, cut))
        sent = shownContext(context + fresh.slice(0, cut), raw.slice(0, raw.length - held.length))
      }
    },
  }
}
