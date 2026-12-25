// Token shapes in text that arrives in pieces: what may still become a key is found before it is
// shown, so the pieces that did arrive can be scanned as whole text.

import { endsSealed } from '@/lib/identity/encryption'

import { ARRIVING_TOKENS } from './nuphos-rule'
import { redactTokenShapesSync } from './scan'
import { scanView, shortenHidden } from './scan-view'
import { atTokenStart, opened } from './token-start'

import type { ScanView } from './scan-view'

/** How much shown text a scan needs back: a key's name and what stands between it and the value. */
const SHOWN_CHARS = 64
// Far above a real key. A longer run is not waited for, so the cost of re-reading it is bounded.
const MAX_TOKEN_CHARS = 8192
const MAX_PEM_CHARS = 16_384
// The longest fixed opening of a token shape.
const OPENING_CHARS = 12

type Ending = {
  /** What the token goes on with, up to the end of the text. */
  char: RegExp
  pattern: RegExp
  /** How far in front of those characters the token may begin. */
  back: number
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
    String.raw`(?:${VALUE_NAMES.join('|')})\\?["']?\s*[=:]\s*\\?["']?([a-z0-9/+=]*)$`,
    'dgi',
  ),
)
const NAMED_ENDING: Ending = { char: /[a-z0-9/+=]/i, pattern: NAMED_VALUE, back: SHOWN_CHARS }
// The shapes that go on with the same characters are looked for together.
const TOKEN_ENDINGS = Array.from(new Set(ARRIVING_TOKENS.map((token) => token.body)), (body) => {
  const sources = ARRIVING_TOKENS.filter((token) => token.body === body).map(({ source }) => source)
  const pattern = new RegExp(`(?:${Array.from(new Set(sources)).join('|')})$`, 'gu')

  return { char: new RegExp(body), pattern: atTokenStart(pattern), back: OPENING_CHARS }
})
// Such a name with what follows it so far, or as much of it as ends the text.
const NAME_SO_FAR = atTokenStart(
  new RegExp(
    String.raw`(?:${VALUE_NAMES.join('|')})\\?["']?\s*(?:[=:]\s*\\?["']?[a-z0-9/+=]*)?|(?:${opened(VALUE_NAMES, '')})$`,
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

/** Whether `body` can be base64 lines so far: only the last one is short, unlike words. */
function readsAsPem(body: string): boolean {
  const text = body.replace(PEM_FIELDS, '')
  const dash = text.indexOf('-')
  const end = dash < 0 ? text.length : dash

  if (dash >= 0 && !PEM_LAST.test(text.slice(dash))) return false
  const lines = text.slice(0, end).split(PEM_BREAKS).filter(Boolean)

  return lines.slice(0, -1).every((line) => /^[A-Za-z0-9+/=]{20,}$/.test(line))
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
function endingIn(text: string, { char, pattern, back }: Ending): RegExpExecArray | null {
  let run = text.length

  while (run > 0 && char.test(text[run - 1] ?? ' ')) run--
  pattern.lastIndex = Math.max(0, run - back)

  return pattern.exec(text)
}

/** Where a key that is not complete may begin at the end of `text`; text.length when none. */
function arrivingStart(text: string): number {
  // Ciphertext may spell a key's first letters.
  if (endsSealed(text)) return text.length
  const start = Math.min(
    ...TOKEN_ENDINGS.map((ending) => endingIn(text, ending)?.index ?? text.length),
    endingIn(text, NAMED_ENDING)?.indices?.[1]?.[0] ?? text.length,
  )

  return Math.min(text.length - start > MAX_TOKEN_CHARS ? text.length : start, pemStart(text))
}

/** What later scans need of the text that was shown. */
export function shownContext(shown: string): string {
  if (shown.length <= SHOWN_CHARS) return shown
  const text = shortenHidden(shown)
  // At worst every other character is invisible.
  const chars = scanView(text) ? 2 * SHOWN_CHARS : SHOWN_CHARS

  // A word cut in two does not begin where it was cut.
  return text.length <= chars ? text : text.slice(-chars).replace(/^\w/, '0')
}

function nameGoesOn(before: string, text: string): boolean {
  const end = Math.min(before.length, SHOWN_CHARS)
  const names = Array.from((before.slice(-SHOWN_CHARS) + text).matchAll(NAME_SO_FAR))

  return names.some((name) => name.index < end && name.index + name[0].length > end)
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
export function shapeGoesOn(before: string, text: string): boolean {
  const all = before + text
  const { text: shown, pending } = redactArrivingShapes(all)

  return (
    pending <= before.length ||
    !shown.startsWith(before) ||
    nameGoesOn(before, text) ||
    pemGoesOn(before, text)
  )
}

/** Where a key may begin in the view of `text` without invisible characters. */
function arrivingInView(text: string, view: ScanView): number {
  const start = arrivingStart(view.text)
  // An empty range at the end of the view maps to the end of the text.
  const from = view.toOriginal([start, start])[0]
  // Invisible characters are not in the view, but they are held like any other.
  const limit = view.text.startsWith(PEM_BEGIN, start) ? MAX_PEM_CHARS : MAX_TOKEN_CHARS

  return text.length - from > limit ? text.length : from
}

/**
 * `text` with its complete token shapes replaced, where more of it may follow. From `pending` on
 * it may be part of a key, so it is left as it is, to be scanned again with what comes next.
 */
export function redactArrivingShapes(text: string): { text: string; pending: number } {
  const view = scanView(text)
  const start = arrivingStart(text)
  const upTo = (cut: number) => {
    const shown = redactTokenShapesSync(text.slice(0, cut))

    return { text: shown + text.slice(cut), pending: shown.length }
  }

  if (!view) return upTo(start)
  // An invisible character may stand inside a key, or be all that parts it from a word.
  const inView = arrivingInView(text, view)
  const first = upTo(Math.min(start, inView))
  const whole = redactTokenShapesSync(text)
  const sent = first.text.slice(0, first.pending)

  if (whole.startsWith(sent)) return first
  // The cut is inside a complete key, and another may begin there: both wait, from the first on.
  let from = 0

  while (sent[from] === whole[from]) from++

  return first.text.length - from > MAX_TOKEN_CHARS
    ? upTo(Math.max(start, inView))
    : { text: first.text, pending: from }
}
