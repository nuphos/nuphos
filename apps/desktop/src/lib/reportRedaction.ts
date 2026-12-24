// Redaction for anything that leaves the app as telemetry. Error text often
// echoes backend payloads, and this tool handles tokens, kubeconfigs, and pod
// logs — strip likely-sensitive substrings and cap the length before reporting.
// Telemetry needs the failure shape, not the full payload.
//
// Lives apart from `analytics.ts` so it can be tested without pulling in
// posthog-js and `import.meta.env`. Under-redacting is a privacy bug, so the
// patterns are exercised directly in reportRedaction.test.ts.

import { sourceText } from '../i18n/index.ts'

import { redactSecrets } from './secretRedaction.ts'

/** Upper bound on reported text, applied after redaction. */
export const MAX_REPORT_TEXT_LENGTH = 500

// Backend and runtime errors echo what they were asked about: cloud account
// ids, ARNs, database object ids and file or request paths. None of that is
// needed to group a failure, and it names the user's resources, so it is
// replaced. Every quantifier is bounded (`sonarjs/super-linear-regex`).
//   - ARN: partition, service, region, 12-digit account, then the resource.
//   - account id: exactly 12 digits, so longer numbers (timestamps) stay.
//   - UUID, and a 24-character hex object id.
//   - path: a leading `/` that does not follow a word, `:` or `/` (so a URL
//     keeps its host and `and/or` is left alone) and has at least two
//     segments, or a Windows drive path. Segments take any letter or digit,
//     not only ASCII. A path in quotes is taken whole, and a name under a
//     home directory may hold spaces (up to three words), as `Jane Doe` does.
const ARN = /\barn:aws[a-z-]{0,16}:[a-z0-9-]{1,32}:[a-z0-9-]{0,32}:\d{0,12}:[^\s"',;)]{1,256}/g
const ACCOUNT_ID = /(?<![\d-])\d{12}(?![\d-])/g
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const OBJECT_ID = /\b[0-9a-f]{24}\b/gi
const QUOTED_PATH = /(["'])(?:\/|[a-z]:\\)[^"'\n]{1,512}\1/giu
const HOME_PATH =
  /(?<![\p{L}\p{N}_.:/-])(?:\/(?:Users|home)\/|[a-z]:\\Users\\)[\p{L}\p{N}_.@+~-]{1,64}(?: [\p{L}\p{N}_.@+~-]{1,64}){0,2}[/\\][^\s"']{0,512}/giu
const UNIX_PATH = /(?<![\p{L}\p{N}_.:/-])(?:\/[\p{L}\p{N}_.@+~-]{1,128}){2,32}/gu
const WINDOWS_PATH = /\b[a-z]:\\(?:[^\\\s"']{1,128}\\){0,32}[^\\\s"']{1,128}/giu

function redactIdentifiers(value: string): string {
  return value
    .replace(ARN, '[redacted_arn]')
    .replace(QUOTED_PATH, '$1[redacted_path]$1')
    .replace(HOME_PATH, '[redacted_path]')
    .replace(WINDOWS_PATH, '[redacted_path]')
    .replace(UNIX_PATH, '[redacted_path]')
    .replace(UUID, '[redacted_id]')
    .replace(OBJECT_ID, '[redacted_id]')
    .replace(ACCOUNT_ID, '[redacted_id]')
}

export function sanitizeReportText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined

  // Report the English key, not the user's translation, so one failure stays
  // one group in every locale.
  return redactIdentifiers(redactSecrets(sourceText(value))).slice(0, MAX_REPORT_TEXT_LENGTH)
}
