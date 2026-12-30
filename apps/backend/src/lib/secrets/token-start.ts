// Where a token may begin. A word boundary is not enough: callers also scan JSON-encoded text
// and URLs, where the escape in front of a token ends in a letter or digit (`\n`, `\u000b`,
// `%3D`, `%253D`) and hides the boundary its decoded form has.
const TEXT_ESCAPES = String.raw`\\[bfnrt]|\\u[0-9A-Fa-f]{4}|%(?:25)?[0-9A-Fa-f]{2}`
// The same goes for a terminal's color codes, raw or with the escape character written out
// (`\u001b`, `\x1b`, `\033`, `\e`, `^[`). A real code is far shorter than the limit.
const ESC = String.raw`(?:\u001b|\\u001[bB]|\\x1[bB]|\\033|\\e|\^\[)`
const CODE_START = String.raw`(?:${ESC}\[|\u009b)[0-9;:?]{0,32}`
const TERMINAL_CODES = String.raw`${CODE_START}[A-Za-z]|${ESC}[()][0-9A-Z]`
// Terminal codes first: a written-out `\u001b[32m` also begins with a text escape.
const ESCAPES = `${TERMINAL_CODES}|${TEXT_ESCAPES}`
const AFTER_ESCAPE = `(?<=${ESCAPES})`

const ESCAPE_ENDING = String.raw`(?:${CODE_START}|${ESC}[()]?|\\(?:u[0-9A-Fa-f]{0,3}|x1?|03?)?|\^|%(?:25)?[0-9A-Fa-f]?)$`

/** The escapes AFTER_ESCAPE reads, or as much of one as ends the text. */
export const ESCAPE_SO_FAR = new RegExp(`${ESCAPE_ENDING}|${ESCAPES}`, 'g')

/** The longest escape AFTER_ESCAPE reads, for a scan that has to keep what came before. */
export const ESCAPE_CHARS = 40

const WORD_BOUNDARY = String.raw`\b`
const tokenStart = (boundary: string) => `(?:${boundary}|${AFTER_ESCAPE})`

/**
 * `pattern`, matched only where a token may begin: after an escape, or where `boundary` holds.
 * An escape ends in front of the token's own characters, so a long run still has one start.
 */
export function atTokenStart(pattern: RegExp, boundary = WORD_BOUNDARY): RegExp {
  return new RegExp(`${tokenStart(boundary)}(?:${pattern.source})`, pattern.flags)
}

/**
 * `pattern` from `atTokenStart`, matched only where an underscore joins the token to a name in
 * front of it (`KEY_ghp_...`); null for a pattern with a boundary of its own.
 */
export function afterName(pattern: RegExp): RegExp | null {
  const start = tokenStart(WORD_BOUNDARY)

  return pattern.source.startsWith(start)
    ? new RegExp(`(?<=_)${pattern.source.slice(start.length)}`, pattern.flags)
    : null
}

/**
 * The source of a pattern for a token that is still arriving: one of `openings` as far as it has
 * come, then `body`. It needs `least` characters, so one common letter alone is not taken for one.
 */
export function opened(openings: string[], body: string, least = 2): string {
  const sources = openings.map(
    (opening) =>
      opening.slice(0, least) +
      Array.from(opening.slice(least)).reduceRight((rest, next) => `(?:${next}${rest})?`, body),
  )

  return sources.join('|')
}

/** One or more tokens that may still be arriving, as `source`; what follows the opening is `body`. */
export type ArrivingToken = {
  source: string
  body: string
  openings?: string[]
  /** It may also begin inside a word, told by its first three characters: many end in two. */
  inWord?: boolean
}

/** A token that begins with one of `openings` and goes on with characters of the class `body`. */
export function arriving(openings: string[], body: string, repeat = '*'): ArrivingToken {
  return { source: opened(openings, body + repeat), body, openings }
}

export type Shape = {
  kind: string
  pattern: RegExp
  /** Capture group holding the secret; the rest of the match stays readable. */
  group?: number
}

export type Range = readonly [number, number]

/** Where `shape` finds a secret in `text`. */
export function shapeRanges(text: string, shape: Shape): Range[] {
  return [...text.matchAll(shape.pattern)].flatMap((match) => {
    const range = match.indices?.[shape.group ?? 0]

    return range ? [[range[0], range[1]] as const] : []
  })
}

export type TokenShape = Shape & {
  /** How one still arriving ends a text; null when `arriving.ts` looks for it itself. */
  arriving: ArrivingToken | null
}
