// Nuphos tokens an agent may echo, taken out of its reply before this computer seals it
// (nuphos/nuphos#7150): the backend redacts them from plaintext replies but cannot read a sealed
// one. Without the backend's signing keys every HS256 or ES256 JWT counts, which only redacts more.

// How a token the backend signs begins. Either kind of JWT shares the first characters.
const STARTS = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.', // base64url of the fixed HS256 JWT header
  'nuphos-runtime-skills-v1.',
]
// The bound on the rest of a JWT header, far above what the backend signs, keeps a long reply quick.
const TOKENS = [
  /eyJhbGciOiJ[IF]UzI1Ni[\w-]{0,200}\.[\w-]+\.[\w-]+/g,
  /nuphos-runtime-skills-v1\.[^\s"'\\]+/g,
]
const SEPARATORS = new Set([' ', '\n', '\r', '\t', '"', "'", '\\'])

export const redactTokens = (text: string) =>
  TOKENS.reduce((out, token) => out.replace(token, '[redacted]'), text)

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
