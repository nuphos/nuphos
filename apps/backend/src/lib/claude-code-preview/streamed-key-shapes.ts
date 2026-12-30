import { redactArrivingShapes, shapeGoesOn, shownContext } from '../secrets/arriving.ts'
import { ARRIVING_TOKENS } from '../secrets/nuphos-rule.ts'
import { findTokenShapesSync, replaceFindings } from '../secrets/scan-sync.ts'
import { withoutHidden } from '../secrets/scan-view.ts'

import { commonPrefix } from './text-owners.ts'

import type { ShapesInText } from '../secrets/shapes-in-text.ts'
import type { SecretFinding } from '../secrets/scan-merge.ts'

// Held text that reads as words, or as no more than a key's first letters: `sk-learn`, `phx`.
const WORDS = /^[a-z_](?:[A-Z]?[a-z_]|-(?!-))*$/
const FIRST_LETTERS = /^A[KS]?I?A?$/
const NEW_WORD = /^[A-Z][a-z]+(?:[A-Z][a-z]{2,})*$/
// A path is read by its last part. A key held from before a slash is longer than that part.
const NOT_IN_KEY = /[^\w+=-]/
const OPENINGS = ARRIVING_TOKENS.flatMap((token) => token.openings ?? [])

/** Whether `word` begins as a key does. `sk-` alone also begins words, such as `sk-learn`. */
const beginsAsKey = (word: string): boolean =>
  /^sk-(?:(?:proj|svcacct|admin|ant|or)-|[\w-]*[A-Z])/.test(word) ||
  OPENINGS.some((opening) => opening !== 'sk-' && word.startsWith(opening))
const RUN = /^[\w+/=-]*/
// A key's random part has a digit well before this.
const UNDECIDED_CHARS = 64
// A JWT Nuphos signs, from its header and on into what it says, up to the end of the text. Its
// header alone tells nothing. A skills token needs no such rule: it is found without its end.
const JWT_SO_FAR = /eyJhbGciOiJ[IF]UzI1Ni[\w-]*\.[\w.-]+$/
// The most text that waits for it, with the invisible characters among them, as for any key.
const UNDECIDED_RAW_CHARS = 8192

/** Whether `held`, the end of `text`, reads as words and not as the random part of a key. */
function readsAsWords(text: string, held: string): boolean {
  const run = withoutHidden(text).split(NOT_IN_KEY).at(-1) ?? ''
  const end = withoutHidden(held)

  if (end === '' || end.length > run.length || beginsAsKey(run)) return false

  return WORDS.test(run) || FIRST_LETTERS.test(run)
}

export type ReaderState = {
  /** The last characters already sent: a key's name, or its first letter, may be in them. */
  sent: string
  held: string
  /** Something else came after the last text, so the next piece starts afresh. */
  interrupted: boolean
  /** Whether `sent` ends in words that were sent early, so only a key's random part joins them. */
  early: boolean
  /** How much text there was. */
  total: number
}

/** `late`: all of it was sent before the text came that tells it is a key. */
export type FoundKey = SecretFinding & { late: boolean }

const START: ReaderState = { sent: '', held: '', interrupted: false, early: false, total: 0 }

/**
 * Finds the known key shapes in text that arrives in pieces, and how far it can be shown;
 * `joined`: also the keys joined to a name in front of them.
 */
export function keyShapeReader(
  joined: boolean,
  shapesIn?: ShapesInText,
  from: ReaderState = START,
) {
  let { sent, held, interrupted, early, total } = from
  let found: FoundKey[] = []
  const redacted = (text: string) =>
    replaceFindings(text, findTokenShapesSync(text, joined, shapesIn))

  const forget = () => {
    sent = ''
    early = false
  }
  /** Keeps what was found in `raw`, the end of the text, for whoever shows it. */
  const keep = (raw: string, keys: SecretFinding[]) => {
    const start = total - raw.length

    for (const { kind, range } of keys)
      found.push({
        kind,
        range: [start + range[0], start + range[1]],
        late: range[1] <= sent.length,
      })
  }
  // A key without a digit is told from words by being complete.
  const endsKey = (next: string) => !redacted(sent + next).startsWith(sent)
  /** The keys in `raw`, after which nothing follows: also a JWT that is cut short there. */
  const lastKeys = (raw: string): SecretFinding[] => {
    const keys = findTokenShapesSync(raw, joined, shapesIn)
    const from = JWT_SO_FAR.exec(raw)?.index

    return from === undefined || keys.some(({ range: [, to] }) => to > from)
      ? keys
      : [...keys, { kind: 'jwt', range: [from, raw.length] }]
  }
  const flush = () => {
    if (early && !endsKey(held)) forget()
    const raw = sent + held

    if (held) keep(raw, lastKeys(raw))
    held = ''
    forget()
  }

  /** Sends what is held as it is. What follows may still go on with it. */
  const showHeld = () => {
    sent = shownContext(sent + held)
    held = ''
  }

  // Words do not wait for what comes after a tool call or in another message. A whole key does.
  const boundary = () => {
    if (interrupted) return
    interrupted = true
    const text = sent + held

    // A new word after words that were sent goes too. A key may still go on after all of them.
    if (
      (readsAsWords(text, held) && redacted(text) === text) ||
      (early && NEW_WORD.test(held) && !endsKey(held))
    ) {
      showHeld()
      early = true
    }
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
    release: showHeld,
    /** What comes before `text` ends here, unless `text` goes on with it. */
    begin(text: string) {
      // The end of one message says nothing about where a word in the next one begins.
      // Invisible characters alone do not begin it.
      if (!interrupted || !withoutHidden(text)) return
      if (!shapeGoesOn(sent + held, text, joined, shapesIn)) flush()
      interrupted = false
    },
    push(text: string) {
      total += text.length
      if (early && undecided(held + text)) {
        held += text
        if (held.length > UNDECIDED_RAW_CHARS) showHeld()

        return
      }

      const raw = sent + held + text
      const { text: all, pending, keys } = redactArrivingShapes(raw, joined, shapesIn)
      // Shorter than `sent` when a key that began in it was just replaced.
      const context = commonPrefix(sent, all)
      const fresh = all.slice(context.length)
      const cut = Math.max(0, pending - context.length)

      keep(raw, keys)
      held = fresh.slice(cut)
      if (cut > 0)
        sent = shownContext(context + fresh.slice(0, cut), raw.slice(0, raw.length - held.length))
    },
    /** The keys found since the last call, where they stand in the whole text. */
    take(): FoundKey[] {
      const keys = found

      found = []

      return keys
    },
    total: () => total,
    /** How much of the text can be shown, with its keys replaced. */
    decided: () => total - held.length,
    state: (): ReaderState => ({ sent, held, interrupted, early, total }),
  }
}

/** Whether readers in these states decide the same about all text that follows. */
export const readsOnAlike = (one: ReaderState, other: ReaderState) =>
  one.sent === other.sent &&
  one.held === other.held &&
  one.interrupted === other.interrupted &&
  one.early === other.early

export type KeyShapeReader = ReturnType<typeof keyShapeReader>
