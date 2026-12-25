export const MARKER = '[redacted]'

// A complete token (skills, HS256, ES256). Its signature may spell the start of another token, but
// one that begins with `eyJ` is a payload, after text that only reads like a header.
const COMPLETE = new RegExp(
  [
    String.raw`nuphos-runtime-skills-v1\.[\w-]+\.\d+\.(?!eyJ)[\w-]{43}`,
    String.raw`eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[\w-]+\.(?!eyJ)[\w-]{43}`,
    String.raw`eyJ(?!hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.)[\w-]*\.eyJ[\w-]*\.(?!eyJ)[\w-]{86}`,
  ].join('|'),
  'gu',
)

// How a run ends when a token in it is cut off: that token may go on after another update.
const CUT_OFF = [
  // The first letters of a token: `nu…` of a skills one, `ey` of a signed one.
  /(?:nu(?:p[a-z\d-]*)?|ey)$/u,
  // Its first letter right after a dot or a complete token.
  /\.[_-]?[en]$/u,
  // A skills token before the end of its 43-character signature.
  /nuphos-runtime-skills-v1\.(?![\w-]+\.\d+\.[\w-]{43})[\w.-]*$/u,
  // A signed token in its header, its payload, or an HS256 signature shorter than 43.
  /eyJ[\w-]*(?:\.eyJ[\w-]*(?:\.[\w-]{0,42})?)?$/u,
  // A signed token right after its header, where the payload begins.
  /eyJ[\w-]*\.e?$/u,
  // An ES256 token in the second half of its 86-character signature. An HS256 header is fixed.
  /eyJ(?!hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.)[\w-]*\.eyJ[\w-]*\.[\w-]{43,85}$/u,
]

function isCutOff(run: string): boolean {
  const rest = run.replaceAll(COMPLETE, '/.')

  return CUT_OFF.some((end) => end.test(rest))
}

const SKILLS_START = 'nuphos-runtime-skills-v1.'
const SEPARATOR = /[\s"'\\]/u
// Any token after a skills token, up to the next separator, whatever stands before it.
const LATER_TOKEN = /(?:eyJ|nuphos-runtime-skills-v1\.)[\w.-]*/gu
// Enough of the run to find the token it ends in.
const KEPT_CHARS = 4096

/**
 * A replaced run of token characters that reached the end of its piece. The next pieces may go on
 * with it, and their part is dropped too, as the text of a whole run would be.
 */
export function replacedRun() {
  // Empty when no run is going on.
  let run = ''
  // Whether a skills token came before this piece, or the next one, with no separator since.
  let afterSkills = false
  let nextAfterSkills = false
  const noteSkills = (before: string) => {
    if (before.split(SEPARATOR).at(-1)!.includes(SKILLS_START)) nextAfterSkills = true
  }

  return {
    /** `text` goes on with a run that a marker already stands for. */
    begin: (text: string) => {
      run = text.slice(-KEPT_CHARS)
      noteSkills(text)
    },
    /** `after` is `before` without its tokens. */
    note: (before: string, after: string) => {
      if (after !== before) noteSkills(before)
      if (after !== before && after.endsWith(MARKER) && !before.endsWith(MARKER))
        run = before.slice(-KEPT_CHARS)
    },
    /** Another update or message came: only a token cut off there goes on after it. */
    boundary: () => {
      if (isCutOff(run)) return
      run = ''
      nextAfterSkills = false
    },
    clear: () => {
      run = ''
      nextAfterSkills = false
    },
    /** `text` without the tokens that go on in the run of a skills token, as in whole text. */
    clean: (text: string): string => {
      if (!afterSkills) return text
      // Text before the marker may still be held.
      const marker = text.indexOf(MARKER)
      const start = marker < 0 ? 0 : marker + MARKER.length
      const [later = ''] = text.slice(start).split(SEPARATOR, 1)
      const clean = later.replaceAll(LATER_TOKEN, MARKER)

      return text.slice(0, start) + clean + text.slice(start + later.length)
    },
    /** What follows the run in the next piece. */
    after: (piece: string): string => {
      afterSkills = nextAfterSkills
      nextAfterSkills &&= !SEPARATOR.test(piece)
      if (!run) return piece
      // Dots alone may be the end of a sentence.
      const dots = /^\.+(?![\w-])/u.test(piece) && !isCutOff(run)
      const end = dots ? 0 : /^[\w.-]*/u.exec(piece)![0].length

      if (!afterSkills && (run + piece.slice(0, end)).includes(SKILLS_START)) {
        afterSkills = true
        nextAfterSkills = !SEPARATOR.test(piece)
      }
      run = end === piece.length ? (run + piece).slice(-KEPT_CHARS) : ''

      return piece.slice(end)
    },
  }
}
