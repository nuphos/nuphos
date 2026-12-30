import { mergeFindings } from './scan-merge.ts'
import { codesIn, withoutCodes } from './terminal-codes.ts'

import type { SecretFinding } from './scan-merge.ts'

/**
 * `text` without its terminal codes, one of which may stand inside a key, or null when it has none.
 * What is found in it is added to what was found in `text`, so nothing is found less than before.
 */
export function codelessView(text: string) {
  const codes = codesIn(text)

  if (codes.length === 0) return null

  return {
    text: withoutCodes(text, codes),
    join(found: SecretFinding[], codeless: SecretFinding[]): SecretFinding[] {
      let next = 0
      let removed = 0
      // Findings are in order and apart, so the codes are gone through once.
      const original = (at: number) => {
        for (let code = codes[next]; code && code.at - removed <= at; code = codes[++next])
          removed += code.length

        return at + removed
      }
      const mapped = codeless.map(({ kind, range: [from, to] }): SecretFinding => {
        const start = original(from)

        return { kind, range: [start, original(to - 1) + 1] }
      })

      return mergeFindings([...found, ...mapped], [])
    },
  }
}
