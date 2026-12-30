// KEY=value / key: value / {"key":"value"} whose name smells like a secret, also in JSON encoded
// again, where backslashes precede the quotes, and in a URL carried inside another, where the `=`
// is percent-encoded.
import type { Shape } from './token-start.ts'

// The name and the `=` or `:` after it. `auth(?!ors?(?![\w-]))` exempts "author"/"authors" only as
// the WHOLE key (git and gh output is full of them), so "author-key" still matches. `sig`,
// `signature` and `ticket` must end the name, so "ticketId" and "design" stay readable.
const SECRET_NAME =
  // eslint-disable-next-line sonarjs/regex-complexity -- every way under the threshold drops key names or value forms this rule must cover, and a missed assignment welds a live credential into WORM storage
  /(?:(?:secret|token|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth(?!ors?(?![\w-])))[\w-]{0,64}|(?:signature|ticket|(?<![a-z0-9])sig)(?![\w-]))(?:\\{0,64}["'])?\]?\s*(?:[=:]|%(?:25){0,3}3D)\s*(?:\\{1,64}")?(?!Bearer\b|Basic\b|\[REDACTED|\\+["'])/

// Neither is tried except after a name.
const VALUES = [
  // eslint-disable-next-line sonarjs/super-linear-regex, sonarjs/regex-complexity -- as above
  /((?<=\\")[^"]{5,}[^"\\](?=\\*(?:"|$))|"[^"]{6,}"|'[^']{6,}'|(?<!\\")[^\s"']{6,}(?<!\\))/,
  // An escaped quote does not end a value. Read as well as the one above, not instead: to a shell
  // `'a\'` is closed, and the name after it still counts.
  /("(?:[^"\\]|\\.){6,}"|'(?:[^'\\]|\\.){6,}')/,
]

export const ASSIGNMENTS: Shape[] = VALUES.map((value) => ({
  kind: 'secret-assignment',
  pattern: new RegExp(SECRET_NAME.source + value.source, 'dgi'),
  group: 1,
}))
