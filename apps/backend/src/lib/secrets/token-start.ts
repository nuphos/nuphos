// Where a token may begin. A word boundary is not enough: callers also scan JSON-encoded text
// and URLs, where the escape in front of a token ends in a letter or digit (`\n`, `\u000b`,
// `%3D`, `%253D`) and hides the boundary its decoded form has.
const ESCAPES = String.raw`\\[bfnrt]|\\u[0-9A-Fa-f]{4}|%(?:25)?[0-9A-Fa-f]{2}`
const AFTER_ESCAPE = `(?<=${ESCAPES})`

const ESCAPE_ENDING = String.raw`(?:\\(?:u[0-9A-Fa-f]{0,3})?|%(?:25)?[0-9A-Fa-f]?)$`

/** The escapes AFTER_ESCAPE reads, or as much of one as ends the text. */
export const ESCAPE_SO_FAR = new RegExp(`${ESCAPE_ENDING}|${ESCAPES}`, 'g')

/** The longest escape AFTER_ESCAPE reads, for a scan that has to keep what came before. */
export const ESCAPE_CHARS = 6

/**
 * `pattern`, matched only where a token may begin: after an escape, or where `boundary` holds.
 * An escape ends in front of the token's own characters, so a long run still has one start.
 */
export function atTokenStart(pattern: RegExp, boundary = String.raw`\b`): RegExp {
  return new RegExp(`(?:${boundary}|${AFTER_ESCAPE})(?:${pattern.source})`, pattern.flags)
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
export type ArrivingToken = { source: string; body: string }

/** A token that begins with one of `openings` and goes on with characters of the class `body`. */
export function arriving(openings: string[], body: string, repeat = '*'): ArrivingToken {
  return { source: opened(openings, body + repeat), body }
}

export type Shape = {
  kind: string
  pattern: RegExp
  /** Capture group holding the secret; the rest of the match stays readable. */
  group?: number
}

export type TokenShape = Shape & {
  /**
   * How one still arriving ends a text; null when `arriving.ts` looks for it itself, or when only
   * what follows the token tells it apart.
   */
  arriving: ArrivingToken | null
}
