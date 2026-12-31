// PEM private keys in text that arrives in pieces.

import { opened } from './token-start.ts'

/** Room for a PGP key with several subkeys. The Desktop app's reports use the same limit. */
export const MAX_PEM_CHARS = 65_536
export const PEM_BEGIN = '-----BEGIN '
// Far above a real label such as `RSA `, so a run of capitals is not waited for.
const PEM_LABEL = '[A-Z0-9 ]{0,64}'
const PEM_REST = `${PEM_LABEL}-{0,5}`
// The dashes that close an END line do not open another block.
const PEM_OPENING = new RegExp(`(?<!(?:KEY|BLOCK)-{0,4})(?:${opened([PEM_BEGIN], PEM_REST, 5)})$`)
const PEM_HEADER = new RegExp(`^-----BEGIN ${PEM_LABEL}PRIVATE KEY(?: BLOCK)?-----`)
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/
// The END line so far, or a field's name before its colon.
const PEM_LAST = /^(?:-\w{0,4}|-{2,5}|-----E(?:ND?)?|-----END [A-Z0-9 ]*-{0,5})$/
const PEM_FIELDS = /(?:Proc-Type|DEK-Info|Version|Comment):[^\n\\]*/g
// Line breaks, also written out, and what quotes or numbers the lines of a file.
const PEM_BREAKS = /(?:\\[nrt]|[\s"',>|\\]|\b\d{1,4}[\t:|])+/

const PEM_LINE = /^[A-Za-z0-9+/=]+$/
// Words are not this long. Shorter lines are told from words by being all as long as the first.
const LONG_LINE = 20

/** Whether `body` can be base64 lines so far: only the last one may be shorter, unlike words. */
function readsAsPem(body: string): boolean {
  const text = body.replace(PEM_FIELDS, '')
  const dash = text.indexOf('-')
  const end = dash < 0 ? text.length : dash

  if (dash >= 0 && !PEM_LAST.test(text.slice(dash))) return false
  // A PGP block ends in a short checksum line, `=njUN`.
  const lines = text
    .slice(0, end)
    .split(PEM_BREAKS)
    .filter((line) => line && !line.startsWith('='))
  const width = lines[0]?.length ?? 0
  const fits = (line: string) => line.length === width || Math.min(line.length, width) >= LONG_LINE

  if (width < LONG_LINE && (lines.at(-1) ?? '').length > width) return false

  return lines.slice(0, -1).every((line) => PEM_LINE.test(line) && fits(line))
}

/** Where a PEM block that is not complete may begin at the end of `text`; text.length when none. */
export function pemStart(text: string): number {
  const at = text.lastIndexOf(PEM_BEGIN)
  const header = at < 0 ? undefined : PEM_HEADER.exec(text.slice(at))?.[0]

  if (header) {
    const body = text.slice(at + header.length)

    if (body.length <= MAX_PEM_CHARS && !PEM_END.test(body) && readsAsPem(body)) return at
  }

  return PEM_OPENING.exec(text)?.index ?? text.length
}

/** Whether `before` ends partway into a PEM block's first words and `text` goes on with them. */
export function pemGoesOn(before: string, text: string): boolean {
  for (let length = 1; length < PEM_BEGIN.length; length++) {
    const rest = PEM_BEGIN.slice(length)

    const goesOn = rest.startsWith(text) || text.startsWith(rest)

    if (goesOn && before.endsWith(PEM_BEGIN.slice(0, length))) return true
  }

  return false
}
