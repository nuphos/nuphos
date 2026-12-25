// Finds the tokens this backend signs in text a runtime sends.
import { signedPayload } from './mcp-token'

// Every signed token's header starts like this, whatever stands before it. The first part also
// matches alone, so a long one is read once.
const HEADER_START = 'eyJhbGciOi'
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
