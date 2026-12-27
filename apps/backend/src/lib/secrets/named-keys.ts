// Keys joined by an underscore to a name in front of them: `KEY_ghp_...`.

import { afterName, shapeRanges } from './token-start'

import type { Range, Shape } from './token-start'

// The header is capped as after a hyphen. A GitHub token that ends in a JWT is one key.
const NAMED_JWT: Shape = {
  kind: 'jwt',
  pattern:
    /(?<=_)(?<!ghs_\d{1,20}_)eyJ[A-Za-z0-9_-]{8,512}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/dg,
}

/**
 * `shapes` as they look after a name. They are looked for on their own, so a key that begins
 * earlier does not take the start of one that is found without them.
 */
export function namedShapes(shapes: Shape[]): Shape[] {
  const named = shapes.flatMap(({ kind, pattern, group }) => {
    const joined = afterName(pattern)

    return joined ? [{ kind, pattern: joined, group }] : []
  })

  return [NAMED_JWT, ...named]
}

/** Keys after a name. One without a capital or a digit is a name itself: `test_npm_install_...`. */
export function namedRanges(text: string, shape: Shape): Range[] {
  return shapeRanges(text, shape).filter(([start, end]) => /[A-Z0-9]/.test(text.slice(start, end)))
}
