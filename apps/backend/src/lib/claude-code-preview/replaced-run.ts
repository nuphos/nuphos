export const MARKER = '[redacted]'

// How a run ends when a token in it is cut off: that token may go on after another update.
const CUT_OFF = [
  /(?:nu(?:p[a-z\d-]*)?|ey)$/u,
  /\.(?:[\w-]{43}|[\w-]{86})?[_-]?[en]$/u,
  /nuphos-runtime-skills-v1\.(?![\w-]+\.\d+\.[\w-]{43})[\w.-]*$/u,
  /eyJ[\w-]*(?:\.eyJ[\w-]*(?:\.[\w-]{0,42})?)?$/u,
  /eyJ[\w-]*\.e?$/u,
  // An ES256 token: its signature is longer than that of an HS256 one, whose header is fixed.
  /eyJ(?!hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.)[\w-]*\.eyJ[\w-]*\.[\w-]{43,85}$/u,
]
const isCutOff = (run: string) => CUT_OFF.some((end) => end.test(run))
// Enough of the run to find the token it ends in.
const KEPT_CHARS = 4096

/**
 * A replaced run of token characters that reached the end of its piece. The next pieces may go on
 * with it, and their part is dropped too, as the text of a whole run would be.
 */
export function replacedRun() {
  // Empty when no run is going on.
  let run = ''

  return {
    /** `text` goes on with a run that a marker already stands for. */
    begin: (text: string) => {
      run = text.slice(-KEPT_CHARS)
    },
    /** `after` is `before` without its tokens. */
    note: (before: string, after: string) => {
      if (after !== before && after.endsWith(MARKER) && !before.endsWith(MARKER))
        run = before.slice(-KEPT_CHARS)
    },
    /** Another update or message came: only a token cut off there goes on after it. */
    boundary: () => {
      if (!isCutOff(run)) run = ''
    },
    clear: () => {
      run = ''
    },
    /** What follows the run in the next piece. */
    after: (piece: string): string => {
      if (!run) return piece
      // Dots alone may be the end of a sentence.
      const dots = /^\.+(?![\w-])/u.test(piece) && !isCutOff(run)
      const end = dots ? 0 : /^[\w.-]*/u.exec(piece)![0].length

      run = end === piece.length ? (run + piece).slice(-KEPT_CHARS) : ''

      return piece.slice(end)
    },
  }
}
