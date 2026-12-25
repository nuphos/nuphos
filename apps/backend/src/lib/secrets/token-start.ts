// Where a token may begin. A word boundary is not enough: callers also scan JSON-encoded text
// and URLs, where the escape in front of a token ends in a letter or digit (`\n`, `\u000b`,
// `%3D`, `%253D`) and hides the boundary its decoded form has.
const AFTER_ESCAPE = String.raw`(?<=\\[bfnrt]|\\u[0-9A-Fa-f]{4}|%(?:25)?[0-9A-Fa-f]{2})`

/** The longest escape AFTER_ESCAPE reads, for a scan that has to keep what came before. */
export const ESCAPE_CHARS = 6

/**
 * `pattern`, matched only where a token may begin: after an escape, or where `boundary` holds.
 * An escape ends in front of the token's own characters, so a long run still has one start.
 */
export function atTokenStart(pattern: RegExp, boundary = String.raw`\b`): RegExp {
  return new RegExp(`(?:${boundary}|${AFTER_ESCAPE})(?:${pattern.source})`, pattern.flags)
}
