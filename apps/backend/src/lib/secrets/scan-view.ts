// Invisible format characters (zero-width space and joiners, word joiner, BOM,
// soft hyphen, directional marks, the rest of Unicode category Cf and variation selectors) render as
// nothing, yet they split a token as far as a pattern is concerned. The
// scanners therefore read a view of the text without them and map each range
// back, so redaction still edits the original string.

const HIDDEN_TEST = /[\p{Cf}\u00AD\p{Variation_Selector}]/u
const HIDDEN_ALL = /[\p{Cf}\u00AD\p{Variation_Selector}]/gu
const HIDDEN_REST =
  /(?<=[\p{Cf}\u00AD\p{Variation_Selector}])[\p{Cf}\u00AD\p{Variation_Selector}]+/gu

type Bounds = readonly [number, number]

export type ScanView = {
  /** The text with every invisible format character removed. */
  text: string
  /** Maps a range in `text` to the same range of the original, covering any hidden characters inside it. */
  toOriginal: (range: Bounds) => Bounds
}

/** `text` with one invisible character left of each run, which parts words as the run does. */
export function shortenHidden(text: string): string {
  return text.replace(HIDDEN_REST, '')
}

/** `text` without its invisible characters. */
export function withoutHidden(text: string): string {
  return scanView(text)?.text ?? text
}

/** A view of `text` without invisible format characters, or null when it has none. */
export function scanView(text: string): ScanView | null {
  if (!HIDDEN_TEST.test(text)) return null
  const kept: string[] = []
  // original[i] is the offset in `text` of the i-th UTF-16 unit of the view.
  const original: number[] = []
  let last = 0

  for (const match of text.matchAll(HIDDEN_ALL)) {
    const piece = text.slice(last, match.index)

    kept.push(piece)
    for (let i = 0; i < piece.length; i++) original.push(last + i)
    last = match.index + match[0].length
  }
  const tail = text.slice(last)

  kept.push(tail)
  for (let i = 0; i < tail.length; i++) original.push(last + i)

  return {
    text: kept.join(''),
    toOriginal: ([from, to]) => {
      const start = original[from] ?? text.length

      return [start, to > from ? (original[to - 1] ?? text.length - 1) + 1 : start]
    },
  }
}
