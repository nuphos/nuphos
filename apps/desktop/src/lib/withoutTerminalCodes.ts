import { codesIn } from '../../../backend/src/lib/secrets/terminal-codes.ts'

// Terminal codes hide where a word or a value starts, so each is read as a space.
// `\e` without a `[` is kept: in `\echo` it is the start of a Windows folder name.
export function withoutTerminalCodes(value: string) {
  let kept = ''
  let from = 0

  for (const { at, length } of codesIn(value)) {
    if (/^\\+e[^[]/.test(value.slice(at, at + length))) continue
    kept += `${value.slice(from, at)} `
    from = at + length
  }

  return kept + value.slice(from)
}
