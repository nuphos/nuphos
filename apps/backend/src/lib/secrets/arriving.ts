// Token shapes in text that arrives in pieces: what may still become a key is found before it is
// shown, so the pieces that did arrive can be scanned as whole text.

import { endsSealed } from '@/lib/identity/encryption'

import { ARRIVING_TOKENS } from './nuphos-rule'
import { findTokenShapesSync, replaceFindings } from './scan'
import { mergeFindings } from './scan-merge'
import { scanView, shortenBlanks, withoutHidden } from './scan-view'
import { afterName, atTokenStart, ESCAPE_CHARS, ESCAPE_SO_FAR, opened } from './token-start'

import type { ShapesInText } from './nuphos-rule'
import type { SecretFinding } from './scan-merge'
import type { ScanView } from './scan-view'

/** How much shown text a scan needs back: a key's name and what stands between it and the value. */
const SHOWN_CHARS = 64
// Far above a real key. A longer run is not waited for, so the cost of re-reading it is bounded.
const MAX_TOKEN_CHARS = 8192
const MAX_PEM_CHARS = 16_384
// How far in front of a token's own characters its opening may begin. A longer opening is made of
// those characters itself, so it is found all the same.
const OPENING_CHARS = 12

type Ending = {
  /** What the token goes on with, up to the end of the text. */
  char: RegExp
  pattern: RegExp
  /** How far in front of those characters the token may begin. */
  back: number
  /** What may stand between the token and what it is known by, however long. */
  gap?: RegExp
}

const VALUE_NAMES = [
  'aws_secret_access_key',
  'secretaccesskey',
  'aws_session_token',
  'sessiontoken',
]
// Only the value is held: the name in front of it is not secret.
const NAMED_VALUE = atTokenStart(
  new RegExp(
    String.raw`(?:${VALUE_NAMES.join('|')})\\*["']?\s*[=:]\s*\\*["']?([a-z0-9/+=]*)$`,
    'dgi',
  ),
)
const NAMED_ENDING: Ending = {
  char: /[a-z0-9/+=]/i,
  gap: /[\s=:"'\\]/,
  pattern: NAMED_VALUE,
  back: SHOWN_CHARS,
}
// The shapes that go on with the same characters are looked for together.
const TOKEN_ENDINGS = Array.from(new Set(ARRIVING_TOKENS.map((token) => token.body)), (body) => {
  const sources = ARRIVING_TOKENS.filter((token) => token.body === body).map(({ source }) => source)
  const pattern = new RegExp(`(?:${Array.from(new Set(sources)).join('|')})$`, 'gu')

  return { char: new RegExp(body), pattern: atTokenStart(pattern), back: OPENING_CHARS }
})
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
      String.raw`(?:(?:${VALUE_NAMES.join('|')})\\*["']?\s*(?:[=:]\s*\\*["']?)?|${opened(VALUE_NAMES, '')})$`,
      'gi',
    ),
  ),
}
// Such a name with what follows it so far, or as much of it as ends the text. Another name may
// begin in the value of the first, so a match takes no characters.
const NAME_SO_FAR = atTokenStart(
  new RegExp(
    String.raw`(?=((?:${VALUE_NAMES.join('|')})\\*["']?\s*(?:[=:]\s*\\*["']?[a-z0-9/+=]*)?|(?:${opened(VALUE_NAMES, '')})$))`,
    'gi',
  ),
)
const PEM_BEGIN = '-----BEGIN '
// Far above a real label such as `RSA `, so a run of capitals is not waited for.
const PEM_LABEL = '[A-Z0-9 ]{0,64}'
const PEM_REST = `${PEM_LABEL}-{0,5}`
// The dashes that close an END line do not open another block.
const PEM_OPENING = new RegExp(`(?<!KEY-{0,4})(?:${opened([PEM_BEGIN], PEM_REST, 5)})$`)
const PEM_HEADER = new RegExp(`^-----BEGIN ${PEM_LABEL}PRIVATE KEY-----`)
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/
// The END line so far, or a field's name before its colon.
const PEM_LAST = /^(?:-\w{0,4}|-{2,5}|-----E(?:ND?)?|-----END [A-Z0-9 ]*-{0,5})$/
const PEM_FIELDS = /(?:Proc-Type|DEK-Info):[^\n\\]*/g
// Line breaks, also written out, and what quotes or numbers the lines of a file.
const PEM_BREAKS = /(?:\\[nrt]|[\s"',>|\\]|\b\d{1,4}[\t:|])+/

const PEM_LINE = /^[A-Za-z0-9+/=]+$/
// Words are not this long. Shorter lines are told from words by being all as long as the first.
const LONG_LINE = 20

/** Whether `body` can be base64 lines so far: only the last one may be shorter, unlike words. */
function readsAsPem(body: string): boolean {
  const text = body.replace(PEM_FIELDS, '')
  const dash = text.indexOf('-')
  const end = dash < 0 ? text.length : dash

  if (dash >= 0 && !PEM_LAST.test(text.slice(dash))) return false
  const lines = text.slice(0, end).split(PEM_BREAKS).filter(Boolean)
  const width = lines[0]?.length ?? 0
  const fits = (line: string) => line.length === width || Math.min(line.length, width) >= LONG_LINE

  if (width < LONG_LINE && (lines.at(-1) ?? '').length > width) return false

  return lines.slice(0, -1).every((line) => PEM_LINE.test(line) && fits(line))
}

function pemStart(text: string): number {
  const at = text.lastIndexOf(PEM_BEGIN)
  const header = at < 0 ? undefined : PEM_HEADER.exec(text.slice(at))?.[0]

  if (header) {
    const body = text.slice(at + header.length)

    if (body.length <= MAX_PEM_CHARS && !PEM_END.test(body) && readsAsPem(body)) return at
  }

  return PEM_OPENING.exec(text)?.index ?? text.length
}

/**
 * The match of `ending` at the end of `text`. It is looked for only where nothing but its own
 * characters follow, so a run that repeats an opening is not read again from each of them.
 */
function endingIn(text: string, { char, pattern, back, gap }: Ending): RegExpExecArray | null {
  let run = text.length

  while (run > 0 && char.test(text[run - 1] ?? '')) run--
  while (run > 0 && gap?.test(text[run - 1] ?? '')) run--
  pattern.lastIndex = Math.max(0, run - back)

  return pattern.exec(text)
}

/** Where a key that is not complete may begin at the end of `text`; text.length when none. */
function arrivingStart(text: string, joined: boolean): number {
  // Ciphertext may spell a key's first letters.
  if (endsSealed(text)) return text.length
  const start = Math.min(
    ...TOKEN_ENDINGS.map((ending) => endingIn(text, ending)?.index ?? text.length),
    endingIn(text, NAMED_ENDING)?.indices?.[1]?.[0] ?? text.length,
  )
  const named = joined ? NAMED_ENDINGS : []
  const afterNames = named.map((ending) => endingIn(text, ending)?.index ?? text.length)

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

/** Whether `before` ends partway into a PEM block's first words and `text` goes on with them. */
function pemGoesOn(before: string, text: string): boolean {
  for (let length = 1; length < PEM_BEGIN.length; length++) {
    const rest = PEM_BEGIN.slice(length)

    const goesOn = rest.startsWith(text) || text.startsWith(rest)

    if (goesOn && before.endsWith(PEM_BEGIN.slice(0, length))) return true
  }

  return false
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
    nameGoesOn(from, to) || pemGoesOn(from, to) || escapeGoesOn(from, to)

  return (
    pending <= before.length ||
    !shown.startsWith(before) ||
    goesOn(before, text) ||
    goesOn(withoutHidden(before), withoutHidden(text))
  )
}

/** Where a key may begin in the view of `text` without invisible characters. */
function arrivingInView(text: string, view: ScanView, joined: boolean): number {
  const start = arrivingStart(view.text, joined)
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
): {
  text: string
  pending: number
  /** What was replaced, where it stands in the text as it came. */
  keys: SecretFinding[]
} {
  const view = scanView(text)
  const start = arrivingStart(text, joined)
  // An invisible character may stand inside a key, or be all that parts it from a word.
  let cut = Math.min(start, view ? arrivingInView(text, view, joined) : start)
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
