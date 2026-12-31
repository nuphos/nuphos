// Finds the tokens this backend signs in text a runtime sends.
import { signedPayload } from './mcp-token'

// Every signed token's header starts like this, whatever stands before it. The first part also
// matches alone, so a long one is read once.
export const HEADER_START = 'eyJhbGciOi'
const SIGNED_TOKEN = /eyJhbGciOi[\w-]*(?:\.[\w-]+\.[\w-]+)?/gu
const SIGNATURE_LENGTHS = [43, 86] // HS256, ES256
// Every signed token ends like this, so text without it is not searched for one.
const SIGNED_END = /\.[\w-]+\.[\w-]{43}/u
const RUN_ON = /(?:\.*[\w-][\w.-]*)?/uy // After a token. Dots alone may be the end of a sentence.
// A skills token and its run, to the last token before a space or quote; other matches hold none.
const SKILLS_TOKEN =
  /nuphos-runtime-skills-v1\.(?:(?:[^\s"'\\]*(?:eyJ|nuphos-runtime-skills-v1\.))?([\w.-]+)|[^\s"'\\]*)/gu
const WHOLE_SKILLS_TOKEN = /nuphos-runtime-skills-v1\.[\w-]+\.\d+\.(?!eyJ)[\w-]{43}/gu

/** The first token this backend signed in `text`, from `from` on. */
function nextSigned(text: string, from: number): { start: number; end: number } | undefined {
  SIGNED_TOKEN.lastIndex = from
  for (let found = SIGNED_TOKEN.exec(text); found; found = SIGNED_TOKEN.exec(text)) {
    const header = found[0].split('.', 1)[0]!
    // Text that looks like a token may run into a real one.
    const inner = header.lastIndexOf(HEADER_START)
    const token = found[0].slice(inner)
    const start = found.index + inner
    const signature = token.lastIndexOf('.') + 1
    const end = SIGNATURE_LENGTHS.map((length) => signature + length).find(
      (length) => length <= token.length && signedPayload(token.slice(0, length)),
    )

    if (end) return { start, end: start + end }
    SIGNED_TOKEN.lastIndex = found.index + header.length
  }

  return undefined
}

/**
 * Replaces every token this backend signed (conversation, plan, skills) in runtime output with a
 * marker, so it never reaches the transcript. Letters, digits, `_`, `-` and `.` right after it go
 * too, as they may be another token. Other JWTs stay. Safe on raw JSON: nothing in it is escaped.
 */
export function redactSignedTokens(original: string): string {
  // Skills tokens first: the other pass also removes what follows a token.
  const text = original.replace(SKILLS_TOKEN, (all, token?: string) => (token ? '[redacted]' : all))

  if (!SIGNED_END.test(text)) return text
  let clean = ''
  let rest = 0

  for (let token = nextSigned(text, 0); token; token = nextSigned(text, rest)) {
    RUN_ON.lastIndex = token.end
    RUN_ON.exec(text)
    clean += `${text.slice(rest, token.start)}[redacted]`
    rest = RUN_ON.lastIndex
  }

  return clean + text.slice(rest)
}

/** What follows the last complete token in `text`; all of it when it holds none. */
export function afterLastToken(text: string): string {
  let end = 0

  for (const skills of text.matchAll(WHOLE_SKILLS_TOKEN)) end = skills.index + skills[0].length
  for (let token = nextSigned(text, 0); token; token = nextSigned(text, token.end))
    end = Math.max(end, token.end)

  return text.slice(end)
}

// A token cut off after an HS256 or ES256 header. A whole one, of any issuer, is no match.
const CUT_OFF = [
  /^eyJhbGciOiJIUzI1Ni[\w-]*\.[\w-]*(?:\.[\w-]{0,42})?$/u,
  /^eyJhbGciOiJFUzI1Ni[\w-]*\.[\w-]*(?:\.[\w-]{0,85})?$/u,
]

/** Text at the end of a turn, also without a signed token that the turn's end cut off. */
export function redactLastTokens(original: string): string {
  const text = redactSignedTokens(original)
  const start = Math.max(0, text.lastIndexOf(HEADER_START))
  const last = text.slice(start)

  return CUT_OFF.some((cut) => cut.test(last)) ? `${text.slice(0, start)}[redacted]` : text
}

const encoded = (part: string) => /^[\w-]*$/u.test(part)
// What a skills token names: a team's id, then a member's and a conversation's, which may be any text.
const encodedIds = (part: string) =>
  encoded(part) && /^[\w-]*(?::|$)/u.test(Buffer.from(part, 'base64url').toString('latin1'))

type TokenKind = {
  start: string
  /** The parts between the start and the signature. Each may also be cut off. */
  parts: ((part: string) => boolean)[]
  signatureLength: number
}

const TOKEN_KINDS: TokenKind[] = [
  { start: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ', parts: [encoded], signatureLength: 43 },
  {
    start: 'eyJhbGciOiJFUzI1Ni',
    parts: [encoded, (part) => encoded(part) && part.slice(0, 3) === 'eyJ'.slice(0, part.length)],
    signatureLength: 86,
  },
  {
    start: 'nuphos-runtime-skills-v1.',
    parts: [encodedIds, (part) => /^\d*$/u.test(part)],
    signatureLength: 43,
  },
]

/** Whether `text` begins with a token of this kind, or is the first part of one. */
function beginsKind(text: string, kind: TokenKind): 'whole' | 'part' | undefined {
  if (kind.start.startsWith(text)) return 'part'
  if (!text.startsWith(kind.start)) return undefined
  const count = kind.parts.length
  const found = text.slice(kind.start.length).split('.', count + 2)
  const last = found.length - 1

  if (!found.slice(0, count).every((part, i) => kind.parts[i]!(part) && (part || i === last)))
    return undefined
  const signature = found[count] ?? ''
  const length = /^[\w-]*/u.exec(signature)![0].length

  if (length >= kind.signatureLength) return 'whole'

  return length === signature.length && last <= count ? 'part' : undefined
}

type Fits = (found: ReturnType<typeof beginsKind>) => boolean

/**
 * Where the first token that fits begins in `text`, which holds no spaces before `end`; `end` when
 * none does. Two starts of a kind with no dot in between fit alike, so only the first is read.
 */
function firstStart(text: string, end: number, fits: Fits): number {
  let first = end

  for (const kind of TOKEN_KINDS) {
    let at = text.indexOf(kind.start)

    while (at >= 0 && at < first) {
      if (fits(beginsKind(text.slice(at), kind))) first = at
      const dot = text.indexOf('.', at)

      at = dot < 0 ? -1 : text.indexOf(kind.start, dot)
    }
  }
  // The text may also end partway into a start.
  for (let at = Math.max(0, text.length - LONGEST_START); at < first; at++)
    if (TOKEN_KINDS.some((kind) => kind.start.startsWith(text.slice(at)))) return at

  return first
}

const LONGEST_START = Math.max(...TOKEN_KINDS.map((kind) => kind.start.length))
const MOST_DOTS = 3

/** The token that the end of `text` cuts off, as far as it came; empty when there is none. */
export function cutOffToken(text: string): string {
  let from = text.length

  for (let dots = 0; from > 0 && /[\w.-]/u.test(text[from - 1]!); from--)
    if (text[from - 1] === '.' && ++dots > MOST_DOTS) break
  const run = text.slice(from)

  return run.slice(firstStart(run, run.length, (found) => found === 'part'))
}

/** The part of a cut-off token that `text` goes on with; empty when `text` is something else. */
export function goesOnIn(cutOff: string, text: string): string {
  return cutOff.slice(firstStart(cutOff + text, cutOff.length, (found) => found !== undefined))
}
