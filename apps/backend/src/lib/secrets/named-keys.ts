// Keys joined by an underscore to a name in front of them: `KEY_ghp_...`.

import { afterName, shapeRanges } from './token-start.ts'

import type { Range, Shape } from './token-start.ts'

// The header is capped as after a hyphen. A GitHub token that ends in a JWT is one key.
const NAMED_JWT: Shape = {
  kind: 'jwt',
  pattern:
    /(?<=_)(?<!ghs_\d{1,20}_)eyJ[A-Za-z0-9_-]{8,512}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/dg,
}

/** Finds `shapes` after a name in a text. */
export function namedKeys(shapes: Shape[]): (text: string) => { kind: string; range: Range }[] {
  const joined = shapes.flatMap(({ kind, pattern, group }) => {
    const named = afterName(pattern)

    return named ? [{ kind, pattern: named, group }] : []
  })
  // They are looked for on their own, so a key that begins earlier does not take the start of one
  // that is found without them.
  const named = [NAMED_JWT, ...joined]
  // Whether there is one at all, asked first: most text has none.
  const any = ['', 'i'].map((flags) => {
    const sources = named
      .filter(({ pattern }) => pattern.ignoreCase === (flags === 'i'))
      .map(({ pattern }) => pattern.source.replace('(?<=_)', ''))

    return new RegExp(`_(?:${sources.join('|')})`, flags)
  })

  return (text) => {
    if (!any.some((pattern) => pattern.test(text))) return []

    return named.flatMap((shape) =>
      shapeRanges(text, shape)
        // One without a capital or a digit is a name itself: `test_npm_install_...`.
        .filter(([start, end]) => /[A-Z0-9]/.test(text.slice(start, end)))
        .map((range) => ({ kind: shape.kind, range })),
    )
  }
}
