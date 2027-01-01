// Masking for a sentence a person reads, such as why their turn failed.
import { findWithoutCodesSync, replaceFindings } from './scan-sync.ts'

// "Unauthorized: Incorrect" and "max_tokens: 200000" name no secret. Only this written form.
const WORD_OR_NUMBER = /^(?:[A-Za-z]{1,20}|\d{1,20})[).,;:!?]*$/

/** `redactSecretsSync`, except that a short word or number after `name: ` stays. */
export function redactSentenceSync(text: string): string {
  const findings = findWithoutCodesSync(text, 'everything').filter(
    ({ kind, range: [start, end] }) =>
      kind !== 'secret-assignment' ||
      text.slice(start - 2, start) !== ': ' ||
      !WORD_OR_NUMBER.test(text.slice(start, end)),
  )

  return replaceFindings(text, findings)
}
