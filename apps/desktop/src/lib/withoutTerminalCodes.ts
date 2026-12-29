import { codesIn } from '../../../backend/src/lib/secrets/terminal-codes.ts'

const BETWEEN_WORDS = /\s+|\[redacted\w*\]/

// Whether each word `other` leaves readable is left readable in `shown` too, in the same order.
function leavesNoMore(other: string, shown: string) {
  let from = 0

  return other.split(BETWEEN_WORDS).every((word) => {
    const at = shown.indexOf(word, from)

    from = at + word.length

    return at >= 0
  })
}

function spaceForCodes(text: string) {
  let kept = ''
  let from = 0

  for (const { at, length } of codesIn(text)) {
    kept += `${text.slice(from, at)} `
    from = at + length
  }

  return kept + text.slice(from)
}

// Terminal codes hide where a word or a value starts, so `redact` also reads the text with a
// space for each code. That reading is used only when it masks more and nothing less, so a
// code inside a value, or text that only looks like a code, such as `list\e[0]`, is unharmed.
export function redactPastCodes(value: string, redact: (text: string) => string) {
  const shown = redact(value)
  const spaced = spaceForCodes(value)

  if (spaced === value) return shown
  const further = redact(spaced)
  const masksMore = leavesNoMore(further, shown) && !leavesNoMore(spaceForCodes(shown), further)

  return masksMore ? further : shown
}
