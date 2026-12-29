// The part of the scanner that reads text at once and needs no package, so the desktop app can use
// it on what it seals before the backend could scan it. scan.ts adds the secretlint preset.

import { codelessView } from './codeless-view.ts'
import { findNuphosSecrets } from './nuphos-rule.ts'
import { mergeFindings, sealedSpans } from './scan-merge.ts'
import { scanView } from './scan-view.ts'

import type { NuphosRuleOptions } from './nuphos-rule.ts'
import type { SecretFinding } from './scan-merge.ts'
import type { ShapesInText } from './shapes-in-text.ts'

export const PROFILES = {
  tokenShapes: {},
  unjoinedShapes: { unjoined: true },
  storedContent: { pemHeaders: true },
  everything: { contextual: true, pemHeaders: true },
} satisfies Record<string, NuphosRuleOptions>

export type ScanProfile = keyof typeof PROFILES

function placeholder(kind: string): string {
  return `[REDACTED:${kind}]`
}

/** `text` with each of `findings` replaced by a marker that names its kind. */
export function replaceFindings(text: string, findings: SecretFinding[]): string {
  let out = ''
  let copiedUntil = 0

  for (const { kind, range } of findings) {
    out += text.slice(copiedUntil, range[0]) + placeholder(kind)
    copiedUntil = range[1]
  }

  return out + text.slice(copiedUntil)
}

/**
 * `redactSecrets` without the secretlint preset, for a caller that cannot
 * await: every structured log line. The Nuphos rule is one linear pass and
 * already covers the key shapes, assignments, auth headers and entropy sweep.
 */
export function redactSecretsSync(text: string): string {
  return replaceFindings(text, findWithoutCodesSync(text, 'everything'))
}

/** `redactTokenShapes` without the secretlint preset, for a caller that cannot await. */
export function redactTokenShapesSync(text: string): string {
  return replaceFindings(text, findWithoutCodesSync(text, 'tokenShapes'))
}

// An AWS secret has no shape of its own, so its field is read together with its name.
const AWS_SECRET_FIELD =
  /^(?:aws_secret_access_key|secretaccesskey|aws_session_token|sessiontoken)$/i

/** What a field's text is read after: its name, when the text says nothing without it. */
export const nameBefore = (field = '') => (AWS_SECRET_FIELD.test(field) ? `${field}=` : '')

/** `redactTokenShapesSync` for the text a field named `field` holds. */
export function redactFieldSync(text: string, field?: string): string {
  const name = nameBefore(field)

  return redactTokenShapesSync(name + text).slice(name.length)
}

/**
 * The known key shapes in `text` as it is, for text that is read without its codes elsewhere;
 * `joined`: also those joined to a name in front of them. `shapesIn` saves what both ways of
 * reading a text have in common.
 */
export function findTokenShapesSync(
  text: string,
  joined: boolean,
  shapesIn?: ShapesInText,
): SecretFinding[] {
  return findSecretsSync(text, joined ? 'tokenShapes' : 'unjoinedShapes', shapesIn)
}

/** Reads `text` as it is and also without its terminal codes, like findSecrets. */
function findWithoutCodesSync(text: string, profile: ScanProfile): SecretFinding[] {
  const codeless = codelessView(text)
  const found = findSecretsSync(text, profile)

  return codeless ? codeless.join(found, findSecretsSync(codeless.text, profile)) : found
}

// The synchronous scan reads the original and the invisible-character-free view, like findSecrets.
function findSecretsSync(
  text: string,
  profile: ScanProfile,
  shapesIn?: ShapesInText,
): SecretFinding[] {
  const options = { ...PROFILES[profile], shapesIn }
  const view = scanView(text)
  const findings = findNuphosSecrets(text, options)
  const sealed = sealedSpans(text)

  if (view) {
    for (const { kind, range } of findNuphosSecrets(view.text, options)) {
      findings.push({ kind, range: view.toOriginal(range) })
    }
    for (const span of sealedSpans(view.text)) sealed.push(view.toOriginal(span))
  }

  return mergeFindings(findings, sealed)
}
