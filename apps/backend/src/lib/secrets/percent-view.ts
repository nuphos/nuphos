// A URL carried inside another arrives percent-encoded: `%3D` for `=`, `%253D` one level deeper.
// The rules also read each level decoded, and map each range back, so redaction still edits the
// original string.
import type { ScanView } from './scan-view.ts'

// ASCII only: the rest are bytes of UTF-8, and `%A0` read alone is a space that would end a value.
const ONCE = /%([0-7][0-9a-f])/gi
// Every level left at once, so no depth is too deep.
const ALL = /%(?:25)*([0-7][0-9a-f])/gi
// Read one level at a time first: where a URL is read, its password's own `%40` is not yet an `@`.
const LEVELS = 4

function decoded(view: ScanView, escape: RegExp): ScanView | null {
  const { text } = view
  const pieces: string[] = []
  // starts[i] is the offset in `text` of the i-th character of the new view.
  const starts: number[] = []
  let last = 0

  const keep = (to: number) => {
    pieces.push(text.slice(last, to))
    for (let i = last; i < to; i++) starts.push(i)
  }

  for (const match of text.matchAll(escape)) {
    keep(match.index)
    pieces.push(String.fromCharCode(Number.parseInt(match[1] ?? '', 16)))
    starts.push(match.index)
    last = match.index + match[0].length
  }
  if (last === 0) return null
  keep(text.length)
  starts.push(text.length)

  return {
    text: pieces.join(''),
    toOriginal: ([from, to]) => view.toOriginal([starts[from] ?? 0, starts[to] ?? text.length]),
  }
}

/** `text` decoded once, twice and so on, for as long as it has escapes left. */
export function percentViews(text: string): ScanView[] {
  const views: ScanView[] = []
  let view: ScanView | null = { text, toOriginal: (range) => range }

  for (let level = 1; level <= LEVELS; level++) {
    view = decoded(view, level === LEVELS ? ALL : ONCE)
    if (!view) break
    views.push(view)
  }

  return views
}
