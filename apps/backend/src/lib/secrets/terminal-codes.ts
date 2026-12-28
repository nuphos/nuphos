// The control sequences a terminal acts on instead of showing: colors, cursor moves, character
// sets, titles and links. Raw, or with the escape character written out (`\u001b`, `\x1b`, `\033`,
// `\e`, `^[`, `%1B`), also where JSON doubled its backslash. One may stand inside a key.

// Bounded, so a long run of backslashes stays cheap.
const SLASHES = String.raw`\\{1,8}`
const WRITTEN = String.raw`${SLASHES}(?:u001[bB]|u\{1[bB]\}|U0000001[bB]|x1[bB]|x\{1[bB]\}|0?33|e)`
const ESC = String.raw`(?:\u001b|\u241b|\^\[|${WRITTEN})`
const PERCENT_ESC = '%(?:25)?1[bB]'
const CSI = String.raw`(?:${ESC}\[|${PERCENT_ESC}(?:\[|%(?:25)?5[bB])|\u009b|${SLASHES}(?:u009|x9)[bB])`
// A real code is far shorter.
const PARAMETERS = String.raw`(?:[0-?]|%(?:25)?3[bB]){0,64}[ -/]{0,2}`
const SHORT = String.raw`${ESC}(?:[()*+][0-9A-Z<=>]|[78=>DEHMNOZc])|[\u000e\u000f]|${SLASHES}(?:u000|x0)[efEF]`
// A title, a link or a message to the terminal: its text is not shown, up to a bell or `ESC \`.
const STRING_OPEN = String.raw`${ESC}[\]PX_^]`
const STRING_TEXT = String.raw`[^\u0000-\u001f\u009c\\^\u241b]{0,2048}`
// The backslash of `ESC \` ends where another code begins: a written-out one starts with its own.
const CLOSING_SLASHES = String.raw`(?:\\{1,8}?(?=${CSI}|${SHORT}|${STRING_OPEN})|\\{1,8})`
const STRING_END = String.raw`(?:\u0007|\u009c|${SLASHES}(?:u0007|x07|0?07|a)|${ESC}${CLOSING_SLASHES})`

// How any of them begins, read first so that other text is passed over quickly.
const FIRST = String.raw`[\u001b\u241b\u009b\u000e\u000f^%\\]`
const CODE = String.raw`(?=${FIRST})(?:${STRING_OPEN}${STRING_TEXT}${STRING_END}|${CSI}${PARAMETERS}[@-~]|${SHORT})`
const CODES = new RegExp(CODE, 'g')
const ONE_CODE = new RegExp(CODE)
const MAY_HOLD_CODE = new RegExp(`(?:${FIRST})`)

const ESC_SO_FAR = String.raw`${SLASHES}(?:u(?:0{0,2}|001|009|\{1?|\{1[bB])|U0{0,6}1?|x[19]?|x\{(?:1[bB]?)?|03?|3)?|\^|%(?:25?)?1?`
// Only a real title or link waits for its end: `^[]` is also how a pattern may begin.
const RAW_STRING_OPEN = String.raw`(?:\u001b|${SLASHES}u001[bB])[\]PX_^]`
const CODE_SO_FAR = new RegExp(
  [
    String.raw`${RAW_STRING_OPEN}${STRING_TEXT}(?:${ESC}|${ESC_SO_FAR})?`,
    `${CSI}${PARAMETERS}(?:%(?:25?)?3?)?`,
    String.raw`${PERCENT_ESC}(?:%(?:25?)?5?)?`,
    String.raw`${ESC}[()*+]?`,
    ESC_SO_FAR,
  ]
    .map((source) => `(?:${source})$`)
    .join('|'),
)
const STRING_BEFORE_BACKSLASH = new RegExp(`${STRING_OPEN}${STRING_TEXT}${ESC}$`)
/** The longest a code can be, so a search for one that is cut in two is bounded. */
const CODE_CHARS = 2200

/** Where a code that is not complete begins at the end of `text`; text.length when none. */
export function codeSoFar(text: string): number {
  const from = Math.max(0, text.length - CODE_CHARS)
  const end = text.slice(from)

  if (!MAY_HOLD_CODE.test(end)) return text.length
  const at = CODE_SO_FAR.exec(end)?.index ?? end.length

  // A backslash that may begin a code can also be the one that ends a title or link: `ESC \`.
  if (end[at] !== '\\') return from + at

  return from + (STRING_BEFORE_BACKSLASH.exec(end.slice(0, at))?.index ?? at)
}

/** Whether `text` holds a code. */
export const hasCode = (text: string) => MAY_HOLD_CODE.test(text) && ONE_CODE.test(text)

/** The codes in `text`, first to last. */
export function codesIn(text: string): { at: number; length: number }[] {
  if (!MAY_HOLD_CODE.test(text)) return []

  return Array.from(text.matchAll(CODES), ({ index, 0: code }) => ({
    at: index,
    length: code.length,
  }))
}

/** `text` without `codes`, which are in it. */
export function withoutCodes(text: string, codes: { at: number; length: number }[]): string {
  let from = 0
  let kept = ''

  for (const { at, length } of codes) {
    kept += text.slice(from, at)
    from = at + length
  }

  return kept + text.slice(from)
}
