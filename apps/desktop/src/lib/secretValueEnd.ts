// Where the value of a secret field ends, for secretRedaction.ts.

// Where the value that `opening` starts at `start` ends: after its closing quote,
// or else at the end of the line.
export function scanQuoted(value: string, start: number, opening: string) {
  const quote = opening.at(-1)
  const depth = opening.length - 1
  let backslashes = 0
  let end = start + opening.length

  while (end < value.length && value[end] !== '\n' && value[end] !== '\r') {
    const character = value[end]

    end += 1
    // The closing quote has as many backslashes as the opening one, after
    // any literal backslashes that end the value.
    if (character === quote && backslashes % (2 * (depth + 1)) === depth) {
      return { end, closed: true }
    }
    // With fewer backslashes than the opening one, the quote ends the string
    // around the value, so the value was cut off before it.
    if (character === quote && backslashes < depth) {
      return { end: end - 1 - backslashes, closed: false }
    }
    backslashes = character === '\\' ? backslashes + 1 : 0
  }

  return { end, closed: false }
}

export function unquotedEnd(value: string, start: number) {
  let end = start

  while (end < value.length && !/[\s"',;&}\]]/.test(value[end])) end += 1

  return end
}
