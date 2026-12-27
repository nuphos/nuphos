// The part of the scanner that reads text at once and needs no package, so the desktop app can use
// it on what it seals before the backend could scan it. scan.ts adds the secretlint preset.

import { findNuphosSecrets } from './nuphos-rule.ts'
import { mergeFindings, sealedSpans } from './scan-merge.ts'
import { scanView } from './scan-view.ts'

import type { NuphosRuleOptions } from './nuphos-rule.ts'
import type { SecretFinding } from './scan-merge.ts'

export const PROFILES = {
  tokenShapes: {},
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
  return replaceFindings(text, findSecretsSync(text, 'everything'))
}

/** `redactTokenShapes` without the secretlint preset, for a caller that cannot await. */
export function redactTokenShapesSync(text: string): string {
  return replaceFindings(text, findTokenShapesSync(text))
}

/** What `redactTokenShapesSync` replaces. */
export function findTokenShapesSync(text: string): SecretFinding[] {
  return findSecretsSync(text, 'tokenShapes')
}

// The synchronous scan reads the original and the invisible-character-free view, like findSecrets.
function findSecretsSync(text: string, profile: ScanProfile): SecretFinding[] {
  const view = scanView(text)
  const findings = findNuphosSecrets(text, PROFILES[profile])
  const sealed = sealedSpans(text)

  if (view) {
    for (const { kind, range } of findNuphosSecrets(view.text, PROFILES[profile])) {
      findings.push({ kind, range: view.toOriginal(range) })
    }
    for (const span of sealedSpans(view.text)) sealed.push(view.toOriginal(span))
  }

  return mergeFindings(findings, sealed)
}
