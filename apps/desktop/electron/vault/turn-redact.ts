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

/** A token that was cut short, as the end of a reply or of its connection can leave one. */
const CUT_SHORT = /(?:eyJhbGciOiJ[IF]UzI1Ni|nuphos-runtime-skills-v1\.).*/

// Only the run that ends the text. A pattern anchored on the end would read every other run again
// from every beginning inside it.
export const redactCutShort = (text: string) =>
  redactTokens(text).replace(/[^\s"'\\]+/g, (run, at: number, all: string) =>
    at + run.length < all.length ? run : run.replace(CUT_SHORT, '[redacted]'),
  )

// How each token begins, and how much of that no ordinary word or name is.
const BEGINNINGS = [
  ['eyJhbGciOiJIUzI1Ni', 'eyJ'],
  ['eyJhbGciOiJFUzI1Ni', 'eyJ'],
  ['nuphos-runtime-skills-v1.', 'nuphos-'],
] as const

/** Where the last run of `text` without a separator begins. */
function lastRun(text: string) {
  let at = text.length

  while (at > 0 && !SEPARATORS.has(text[at - 1] ?? ' ')) at--

  return at
}

/**
 * Where a token begins that another frame has cut into; text.length when none has. Narrower than
 * unfinishedToken, so that words stay where they were said.
 */
export function cutToken(text: string): number {
  for (let at = lastRun(text); at < text.length; at++) {
    const tail = text.slice(at)
    const fits = BEGINNINGS.some(
      ([start, least]) =>
        tail.startsWith(start) || (tail.startsWith(least) && start.startsWith(tail)),
    )

    if (fits) return at
  }

  return text.length
}

/**
 * The end of `text` that the next words could make a token of. Once cutToken has let `text` go,
 * that is only a few characters every such token begins with.
 */
export function openBeginning(text: string): string {
  for (let at = lastRun(text); at < text.length; at++) {
    const tail = text.slice(at)

    if (BEGINNINGS.some(([start]) => start.startsWith(tail))) return tail
  }

  return ''
}

/** Where a token may still be arriving at the end of `text`; text.length when none can. */
export function unfinishedToken(text: string): number {
  const run = lastRun(text)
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
