// Token shapes in text that arrives in pieces: what may still become a key is found before it is
// shown, so the pieces that did arrive can be scanned as whole text.

import { endsSealed } from '../identity/encryption.ts'

import { MAX_PEM_CHARS, PEM_BEGIN, pemGoesOn, pemStart } from './arriving-pem.ts'
import {
  AWS_SECRET_BOUNDARY,
  AWS_SECRET_JOINT,
  AWS_SECRET_JOINT_SO_FAR,
  AWS_SECRET_NAMES,
} from './aws-secret-names.ts'
import { ARRIVING_TOKENS } from './nuphos-rule.ts'
import { findTokenShapesSync, replaceFindings } from './scan-sync.ts'
import { mergeFindings } from './scan-merge.ts'
import { scanView, shortenBlanks, withoutHidden } from './scan-view.ts'
import { afterName, atTokenStart, ESCAPE_CHARS, ESCAPE_SO_FAR, opened } from './token-start.ts'

import type { ScanView } from './scan-view.ts'
import type { ArrivingText, ShapesInText } from './shapes-in-text.ts'

/** How much shown text a scan needs back: a key's name and what stands between it and the value. */
const SHOWN_CHARS = 64
// Far above a real key. A longer run is not waited for, so the cost of re-reading it is bounded.
const MAX_TOKEN_CHARS = 8192
// How far in front of a token's own characters its opening may begin. A longer opening is made of
// those characters itself, so it is found all the same.
const OPENING_CHARS = 12

type Ending = {
  /** What the token goes on with, up to the end of the text. */
  char: ReturnType<typeof charsIn>
  pattern: RegExp
  /** How far in front of those characters the token may begin. */
  back: number
  /** What may stand between the token and what it is known by, however long. */
  gap?: RegExp
}

/** Tells the characters of `set`, all of them ASCII, without a pattern for each character. */
function charsIn(set: RegExp) {
  const has = Array.from({ length: 128 }, (_, code) => set.test(String.fromCharCode(code)))

  return (code: number) => has[code] === true
}

// Only the value is held: the name in front of it is not secret.
const NAMED_VALUE = atTokenStart(
  new RegExp(
    String.raw`(?:${AWS_SECRET_NAMES.join('|')})${AWS_SECRET_JOINT}([a-z0-9/+=]*)$`,
    'dgi',
  ),
  AWS_SECRET_BOUNDARY,
)
const NAMED_ENDING: Ending = {
  char: charsIn(/[a-z0-9/+=]/i),
  gap: /[\s=:"'\\]/,
  pattern: NAMED_VALUE,
  back: SHOWN_CHARS,
}
// The shapes that go on with the same characters are looked for together.
const TOKEN_ENDINGS = Array.from(new Set(ARRIVING_TOKENS.map((token) => token.body)), (body) => {
  const sources = ARRIVING_TOKENS.filter((token) => token.body === body).map(({ source }) => source)
  const pattern = new RegExp(`(?:${Array.from(new Set(sources)).join('|')})$`, 'gu')

  return { char: charsIn(new RegExp(body)), pattern: atTokenStart(pattern), back: OPENING_CHARS }
})
// Those that may also begin inside a word.
const IN_WORD_ENDINGS = ARRIVING_TOKENS.filter((token) => token.inWord).map(
  ({ body, openings = [] }): Ending => ({
    char: charsIn(new RegExp(body)),
    pattern: new RegExp(`(?:${opened(openings, body + '*', 3)})$`, 'gu'),
    back: OPENING_CHARS,
  }),
)
const IN_WORD_OPENINGS = ARRIVING_TOKENS.flatMap(({ inWord, openings = [] }) =>
  inWord ? openings : [],
)
// The same tokens joined by an underscore to a name in front of them.
const NAMED_ENDINGS = TOKEN_ENDINGS.flatMap((ending) => {
  const pattern = afterName(ending.pattern)

  return pattern ? [{ ...ending, pattern }] : []
})
// A name, or as much of it as arrived, and what stands between it and a value that has not begun.
const NAME_ENDING: Ending = {
  ...NAMED_ENDING,
  pattern: atTokenStart(
    new RegExp(
      String.raw`(?:(?:${AWS_SECRET_NAMES.join('|')})${AWS_SECRET_JOINT_SO_FAR}|${opened(AWS_SECRET_NAMES, '')})$`,
      'gi',
    ),
    AWS_SECRET_BOUNDARY,
  ),
}
// Such a name with what follows it so far, or as much of it as ends the text. Another name may
// begin in the value of the first, so a match takes no characters.
const NAME_SO_FAR = atTokenStart(
  new RegExp(
    String.raw`(?=((?:${AWS_SECRET_NAMES.join('|')})(?:${AWS_SECRET_JOINT}[a-z0-9/+=]*|${AWS_SECRET_JOINT_SO_FAR})|(?:${opened(AWS_SECRET_NAMES, '')})$))`,
    'gi',
  ),
  AWS_SECRET_BOUNDARY,
)

/** Where `ending` may begin at the earliest, at the end of `text`. */
function endingFrom(text: string, { char, back, gap }: Ending): number {
  let run = text.length

  while (run > 0 && char(text.charCodeAt(run - 1))) run--
  while (run > 0 && gap?.test(text[run - 1] ?? '')) run--
  // A run of blanks, such as a deep indent, counts as one character.
  for (let left = back; left > 0 && run > 0; left--) {
    run--
    while (run > 0 && /\s\s/.test(text.slice(run - 1, run + 1))) run--
  }

  return run
}

/**
 * The match of `ending` at the end of `text`. It is looked for only where nothing but its own
 * characters follow, so a run that repeats an opening is not read again from each of them.
 */
function endingIn(text: string, ending: Ending): RegExpExecArray | null {
  ending.pattern.lastIndex = endingFrom(text, ending)

  return ending.pattern.exec(text)
}

/** The same for an ending that follows an underscore, which is looked for first. */
function namedEndingIn(text: string, ending: Ending): RegExpExecArray | null {
  const from = endingFrom(text, ending)

  if (!text.includes('_', Math.max(0, from - 1))) return null
  ending.pattern.lastIndex = from

  return ending.pattern.exec(text)
}

/** Where a key without a name in front of it may begin at the end of `text`. */
function unjoinedStart(text: string): number {
  return Math.min(
    ...[...TOKEN_ENDINGS, ...IN_WORD_ENDINGS].map(
      (ending) => endingIn(text, ending)?.index ?? text.length,
    ),
    endingIn(text, NAMED_ENDING)?.indices?.[1]?.[0] ?? text.length,
  )
}

/** Where a key that is not complete may begin at the end of `text`; text.length when none. */
function arrivingStart(text: string, joined: boolean, shapesIn?: ShapesInText): number {
  // Ciphertext may spell a key's first letters.
  if (endsSealed(text)) return text.length
  const start = shapesIn?.starts.get(text) ?? unjoinedStart(text)

  shapesIn?.starts.set(text, start)
  const named = joined ? NAMED_ENDINGS : []
  const afterNames = named.map((ending) => namedEndingIn(text, ending)?.index ?? text.length)

  return [start, ...afterNames]
    .filter((from) => text.length - from <= MAX_TOKEN_CHARS)
    .reduce((first, from) => Math.min(first, from), pemStart(text))
}

/** The value name, or as much of it as arrived, that ends `text`. */
function nameEnding(text: string): string {
  const name = endingIn(text, NAME_ENDING)?.[0] ?? ''
  // An invisible character may stand inside the name, or be what parts it from a word.
  const seen = endingIn(withoutHidden(text), NAME_ENDING)?.[0] ?? ''

  return seen.length > name.length ? seen : name
}

/** What later scans need of the text that was shown, and of what it was before keys were replaced. */
export function shownContext(shown: string, scanned = shown): string {
  // A key in front of a value's name may have been replaced together with it.
  const name = scanned === shown ? '' : nameEnding(scanned)

  if (name && !shown.endsWith(name)) return shortenBlanks(name)
  if (shown.length <= SHOWN_CHARS) return shown
  const text = shortenBlanks(shown)
  // At worst every other character is invisible.
  const chars = scanView(text) ? 2 * SHOWN_CHARS : SHOWN_CHARS

  // A word cut in two does not begin where it was cut.
  return text.length <= chars ? text : text.slice(-chars).replace(/^\w/, '0')
}

function nameGoesOn(before: string, text: string): boolean {
  const shown = shownContext(before)
  const end = shown.length

  for (const name of (shown + text).matchAll(NAME_SO_FAR)) {
    if (name.index >= end) return false
    if (name.index + (name[1] ?? '').length > end) return true
  }

  return false
}

/** Whether an escape, after which a key may begin, stands partly in `before` and in `text`. */
function escapeGoesOn(before: string, text: string): boolean {
  const start = before.slice(-ESCAPE_CHARS)
  const escapes = Array.from((start + text.slice(0, ESCAPE_CHARS)).matchAll(ESCAPE_SO_FAR))

  return escapes.some(
    ({ index, 0: escape }) => index < start.length && index + escape.length > start.length,
  )
}

/** Whether an opening that may stand inside a word begins in `before` and goes on in `text`. */
function openingGoesOn(before: string, text: string): boolean {
  return IN_WORD_OPENINGS.some((opening) =>
    Array.from(opening.slice(1), (_, at) => at + 1).some((at) => {
      const rest = opening.slice(at)

      return before.endsWith(opening.slice(0, at)) && rest.startsWith(text.slice(0, rest.length))
    }),
  )
}

/** Whether a key in `before`, or the value it names, may go on in `text`. */
export function shapeGoesOn(
  before: string,
  text: string,
  joined: boolean,
  shapesIn?: ShapesInText,
): boolean {
  const all = before + text
  const { text: shown, pending } = redactArrivingShapes(all, joined, shapesIn)
  const goesOn = (from: string, to: string) =>
    nameGoesOn(from, to) || pemGoesOn(from, to) || escapeGoesOn(from, to) || openingGoesOn(from, to)

  return (
    pending < before.length ||
    !shown.startsWith(before) ||
    goesOn(before, text) ||
    goesOn(withoutHidden(before), withoutHidden(text))
  )
}

/** Where a key may begin in the view of `text` without invisible characters. */
function arrivingInView(
  text: string,
  view: ScanView,
  joined: boolean,
  shapesIn?: ShapesInText,
): number {
  const start = arrivingStart(view.text, joined, shapesIn)
  // An empty range at the end of the view maps to the end of the text.
  const from = view.toOriginal([start, start])[0]
  // Invisible characters are not in the view, but they are held like any other.
  const limit = view.text.startsWith(PEM_BEGIN, start) ? MAX_PEM_CHARS : MAX_TOKEN_CHARS

  return text.length - from > limit ? text.length : from
}

/**
 * `text` with its complete token shapes replaced, where more of it may follow. From `pending` on
 * it may be part of a key, so it is left as it is, to be scanned again with what comes next.
 * `joined`: also look for keys joined to a name in front of them.
 */
export function redactArrivingShapes(
  text: string,
  joined: boolean,
  shapesIn?: ShapesInText,
): ArrivingText {
  // Only an underscore joins a key to a name, so without one both ways of reading find the same.
  if (joined && text.includes('_')) return readArriving(text, true, shapesIn)
  const read = shapesIn?.arriving.get(text) ?? readArriving(text, false, shapesIn)

  shapesIn?.arriving.set(text, read)

  return read
}

function readArriving(text: string, joined: boolean, shapesIn?: ShapesInText): ArrivingText {
  const view = scanView(text)
  const start = arrivingStart(text, joined, shapesIn)
  // An invisible character may stand inside a key, or be all that parts it from a word.
  let cut = Math.min(start, view ? arrivingInView(text, view, joined, shapesIn) : start)
  const keys = findTokenShapesSync(text, joined, shapesIn)
  const covering = keys.find(({ range: [from, to] }) => from < cut && cut < to)

  if (covering) {
    // Another key may begin inside this complete one: both wait, from the first on.
    const [from, to] = covering.range

    cut = text.length - from > MAX_TOKEN_CHARS ? to : from
  }
  const before = text.slice(0, cut)
  // What follows can decide where a key ends, and can also hide that one does.
  const complete = keys.filter(({ range: [, to] }) => to <= cut)
  const alone = cut < text.length ? findTokenShapesSync(before, joined, shapesIn) : []
  const replaced = mergeFindings([...complete, ...alone], [])
  const shown = replaceFindings(before, replaced)

  return { text: shown + text.slice(cut), pending: shown.length, keys: replaced }
}
