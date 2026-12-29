// Nuphos tokens an agent may echo, taken out of its reply before this computer seals it
// (nuphos/nuphos#7150): the backend redacts them from plaintext replies but cannot read a sealed
// one. Without the backend's signing keys every HS256 or ES256 JWT counts, which only redacts more.

// How a token the backend signs begins. Either kind of JWT shares the first characters.
const STARTS = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.', // base64url of the fixed HS256 JWT header
  'nuphos-runtime-skills-v1.',
]
// The last two parts of a JWT are optional to its pattern, so that a beginning without them is read
// once and not again from every beginning inside it.
const JWT = /eyJhbGciOiJ[IF]UzI1Ni[\w-]*(\.[\w-]+\.[\w-]+)?/g
const SKILLS = /nuphos-runtime-skills-v1\.[^\s"'\\]+/g
const SEPARATORS = new Set([' ', '\n', '\r', '\t', '"', "'", '\\'])

export const redactTokens = (text: string) =>
  text
    .replace(JWT, (found, rest?: string) => (rest ? '[redacted]' : found))
    .replace(SKILLS, '[redacted]')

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
