// Nuphos tokens an agent may echo, taken out of its reply before this computer seals it
// (nuphos/nuphos#7150): the backend redacts them from plaintext replies but cannot read a sealed
// one. Without the backend's signing key every HS256 JWT counts, which only ever redacts more.

// How every token the backend signs begins.
const STARTS = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.', // base64url of the fixed HS256 JWT header
  'nuphos-runtime-skills-v1.',
]
const TOKENS = [
  /\beyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[\w-]+\.[\w-]+/g,
  /\bnuphos-runtime-skills-v1\.[^\s"'\\]+/g,
]
const SEPARATORS = new Set([' ', '\n', '\r', '\t', '"', "'", '\\'])

export const redactTokens = (text: string) =>
  TOKENS.reduce((out, token) => out.replace(token, '[redacted]'), text)

/** A token that was cut short, as the end of a reply or of its connection can leave one. */
const CUT_SHORT = /(?:eyJhbGciOiJ[IF]UzI1Ni|nuphos-runtime-skills-v1\.)[^\s"'\\]*$/

export const redactCutShort = (text: string) => redactTokens(text).replace(CUT_SHORT, '[redacted]')

/** Where a token may still be arriving at the end of `text`; text.length when none can. */
export function unfinishedToken(text: string): number {
  let run = text.length

  while (run > 0 && !SEPARATORS.has(text[run - 1] ?? ' ')) run--
  const tail = text.slice(run)
  const starts = STARTS.flatMap((start) => {
    const inside = tail.indexOf(start.slice(0, 3))

    if (inside >= 0) return [run + inside]
    // The text ends partway into a token's fixed beginning.
    for (let at = 0; at < tail.length; at++) if (start.startsWith(tail.slice(at))) return [run + at]

    return []
  })

  return Math.min(text.length, ...starts)
}
