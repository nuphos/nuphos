// Secret and identifier redaction for text that leaves the app as telemetry:
// report text and the message, stack and cause chain of a captured exception.
// Kept free of the i18n module and anything renderer-only, so the Electron main
// process can use it too without pulling every locale file into its bundle.
//
// Under-redacting is a privacy bug, so the patterns are exercised directly in
// reportRedaction.test.ts and through both capture paths in the analytics tests.

import { scanQuoted, unquotedEnd } from './secretValueEnd.ts'
import { redactPastCodes } from './withoutTerminalCodes.ts'

// `sonarjs/super-linear-regex` wants every quantifier bounded, so the email
// pattern spells out the protocol maxima rather than convenience numbers — a
// bound below the real maximum would match an address only partially and leave
// the tail (i.e. the domain) in the report.
//   - local part: RFC 5321 §4.5.3.1.1 caps it at 64 octets.
//   - each label: RFC 1035 §2.3.4 caps it at 63 octets.
//   - label count: a 253-octet name built from 1-octet labels holds at most
//     127 of them, so 1 leading label + up to 127 more covers every legal name.
const EMAIL = /[A-Z0-9._%+-]{1,64}@[A-Z0-9-]{1,63}(?:\.[A-Z0-9-]{1,63}){1,127}/gi
// In stack frames `name@1.2.3` is a package path (pnpm keeps a version in every
// path), so there an address must end in an alphabetic top-level domain, as
// every real one does.
const EMAIL_IN_FRAME =
  /[A-Z0-9._%+-]{1,64}@[A-Z0-9-]{1,63}(?:\.[A-Z0-9-]{1,63}){0,126}\.[A-Z]{2,63}\b/gi

// Encoded `\n`, `\r`, `\t` and color codes end in a letter that hides where a word starts.
const AFTER_ESCAPE = String.raw`(?<=\\[nrt]|\[[\d;]{0,16}m)`
// Not `\b`, which would also read `_` as part of the word, as in `KEY_sk-...`.
const atStart = (rule: RegExp) =>
  new RegExp(String.raw`(?:(?<![A-Za-z0-9])|${AFTER_ESCAPE})${rule.source}`, rule.flags)

const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,32}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,65536}/g
const CONNECTION_CREDENTIALS = atStart(
  /([a-z][a-z0-9+.-]{1,31}:\/\/)[^/\s:@]{1,256}:[^@\s/]{1,512}@/gi,
)
// Any number of backslashes may precede a quote, as in JSON encoded again.
// `\b` here, not `atStart`: in `_x-token` a name starting at `x` would hide the field `token`.
const SECRET_FIELD_PREFIX = new RegExp(
  String.raw`(?:\b|${AFTER_ESCAPE})([a-z][a-z0-9_-]{0,63})((?:\\*["'])?\s*[:=]\s*)`,
  'gi',
)
const OPENING_QUOTE = /\\*["']/y
const SECRET_FIELDS = new Set([
  'access_token',
  'api_key',
  'apikey',
  'aws_secret_access_key',
  'aws_session_token',
  'client_secret',
  'passphrase',
  'passwd',
  'password',
  'private_key',
  'refresh_token',
  'secret_key',
  'secretaccesskey',
  'sessiontoken',
  'token',
])

// In `\ntoken=` the `n`, or in `[mtoken=` the `m`, reads as part of the field's name.
function isSecretField(field: string, before: string | undefined) {
  const name = field.toLowerCase().replaceAll('-', '_')
  const escaped = /^(\\[nrt]|[[;]m)/.test(`${before}${name}`)

  return SECRET_FIELDS.has(name) || (escaped && SECRET_FIELDS.has(name.slice(1)))
}

function redactSecretAssignments(value: string): string {
  let output = ''
  let copiedUntil = 0

  for (const match of value.matchAll(SECRET_FIELD_PREFIX)) {
    if (!isSecretField(match[1], value[match.index - 1])) continue

    const valueStart = match.index + match[0].length

    OPENING_QUOTE.lastIndex = valueStart
    const opening = OPENING_QUOTE.exec(value)?.[0]
    let valueEnd: number
    let replacement = '[redacted]'

    if (opening) {
      const quoted = scanQuoted(value, valueStart, opening)

      valueEnd = quoted.end
      replacement = `${opening}[redacted]${quoted.closed ? opening : ''}`
    } else {
      // An unquoted value stops at a quote or a space, so inside hidden text it adds
      // nothing, and reading it again would take quadratic time.
      if (valueStart < copiedUntil) continue
      valueEnd = unquotedEnd(value, valueStart)
      if (valueEnd === valueStart) continue
    }

    // An assignment that starts inside what is already hidden can reach past it.
    if (valueEnd <= copiedUntil) continue
    if (valueStart >= copiedUntil) output += value.slice(copiedUntil, valueStart) + replacement
    copiedUntil = valueEnd
  }

  return output + value.slice(copiedUntil)
}

export type RedactSecretsOptions = {
  /** Text from a stack frame, where `name@1.2.3` is a package path and not an address. */
  stackFrame?: boolean
}

/** Text with likely secrets replaced by placeholders. Never truncates. */
export function redactSecrets(value: string, options: RedactSecretsOptions = {}): string {
  const specificallyRedacted = value
    .replace(PRIVATE_KEY, '[redacted_private_key]')
    .replace(CONNECTION_CREDENTIALS, '$1[redacted_credentials]@')
    .replace(atStart(/Authorization\s*[:=]\s*[^\r\n,;]{1,4096}/gi), 'Authorization: [redacted]')
    .replace(atStart(/Bearer\s+[a-z0-9._~+/=-]+/gi), 'Bearer [redacted]')
    .replace(atStart(/Basic\s+[a-z0-9+/=]{8,}/gi), 'Basic [redacted]')
    .replace(atStart(/(?:AKIA|ASIA)[A-Z0-9]{16}\b/g), '[redacted_aws_access_key]')
    .replace(
      atStart(/eyJ[A-Za-z0-9_-]{5,2048}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,4096}\b/g),
      '[redacted_jwt]',
    )
    .replace(
      atStart(
        /(?:(?:sk|phc|ghp|gho|glpat|xox[a-z]|nup|nus)[-_]|xai-|AIza|AQ\.)[A-Za-z0-9_-]{8,}\b/g,
      ),
      '[redacted_key]',
    )

  const redacted = redactSecretAssignments(specificallyRedacted)

  return redacted.replace(options.stackFrame ? EMAIL_IN_FRAME : EMAIL, '[redacted_email]')
}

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
//     A Windows separator may be several backslashes, as in JSON encoded again.
//   - `file://` URL: a local path, as in a packaged app's stack. Web URLs stay.
const ARN = atStart(
  /arn:aws[a-z-]{0,16}:[a-z0-9-]{1,32}:[a-z0-9-]{0,32}:\d{0,12}:[^\s"',;)]{1,256}/g,
)
const ACCOUNT_ID = /(?<![\d-])\d{12}(?![\d-])/g
const UUID = atStart(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi)
const OBJECT_ID = atStart(/[0-9a-f]{24}\b/gi)
const QUOTED_PATH = /(["'])(?:\/|[a-z]:\\)[^"'\n]{1,512}\1/giu
// A file or folder name, and a user's folder name, which may hold spaces.
const SEGMENT = String.raw`[\p{L}\p{N}_.@+~-]{1,64}`
const USER_NAME = `${SEGMENT}(?: ${SEGMENT}){0,2}`
const HOME_PATH = new RegExp(
  String.raw`(?:(?<![\p{L}\p{N}_.:/-])|${AFTER_ESCAPE})(?:\/(?:Users|home)\/|[a-z]:\\{1,32}Users\\{1,32})${USER_NAME}[/\\][^\s"']{0,512}`,
  'giu',
)
const UNIX_PATH =
  /(?:(?<![\p{L}\p{N}_.:/-])|(?<=\\[nrt]|\[[\d;]{0,16}m))(?:\/[\p{L}\p{N}_.@+~-]{1,128}){2,32}/gu
const FILE_URL = new RegExp(
  String.raw`(?:\b|${AFTER_ESCAPE})file:\/\/(?:\/(?:[a-z]:\/)?(?:Users|home)\/${USER_NAME}(?=\/))?[^\s"'<>]{0,1024}`,
  'giu',
)
const WINDOWS_PATH = atStart(/[a-z]:\\{1,32}(?:[^\\\s"']{1,128}\\{1,32}){0,32}[^\\\s"']{1,128}/giu)

/** Text with cloud ids and local paths replaced by placeholders. */
export function redactIdentifiers(value: string): string {
  return value
    .replace(ARN, '[redacted_arn]')
    .replace(FILE_URL, '[redacted_path]')
    .replace(QUOTED_PATH, '$1[redacted_path]$1')
    .replace(HOME_PATH, '[redacted_path]')
    .replace(WINDOWS_PATH, '[redacted_path]')
    .replace(UNIX_PATH, '[redacted_path]')
    .replace(UUID, '[redacted_id]')
    .replace(OBJECT_ID, '[redacted_id]')
    .replace(ACCOUNT_ID, '[redacted_id]')
}

// A message is free text that can name the user's resources. Stack frames are
// not treated this way: their paths are what locates the failure in the code.
export const redactMessage = (value: string) =>
  redactPastCodes(value, (text) => redactIdentifiers(redactSecrets(text)))

const MAX_CAUSE_DEPTH = 5
const NO_MESSAGE = 'Message not reported'
const STACK_FRAME = /^\s+at .*(?::\d+:\d+\)?|\((?:native|<anonymous>)\))$/

// A string is redacted before JSON escaping, which would otherwise hide a
// Windows path (`\\`) or a path at the start of a line (`\n`) from the caller's
// redaction of the whole text. A string that is nothing but a path is left to
// that pass: it sees the quotes and takes the path whole, spaces included.
function redactJsonString(item: string): string {
  return JSON.stringify(item).replace(QUOTED_PATH, '') === '' ? item : redactMessage(item)
}

function describeUnknown(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    const json = JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'string' ? redactJsonString(item) : item,
    )

    if (typeof json === 'string') return json
  } catch {
    // Cyclic or BigInt: fall back to String().
  }

  return String(value)
}

/** What was thrown as an `Error` whose message has secrets and identifiers replaced. */
export function redactedException(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(redactMessage(describeUnknown(error)))

  const copy = new Error(redactMessage(error.message))

  copy.name = error.name

  return copy
}

// The folders of a file on this computer: a `file://` URL or an absolute path
// in a stack frame. The app's own `app://` and dev server URLs do not match.
const FRAME_LOCATION = String.raw`(?<=\bat (?:async )?|\()`
const LOCAL_ROOT = String.raw`(?:file:\/\/|\/|\\\\|[a-z]:[\\/])`
const FILE_AND_LINE = String.raw`(?=[^\\/]*:\d+:\d+\)?$)`
const LOCAL_FOLDERS = new RegExp(`${FRAME_LOCATION}${LOCAL_ROOT}.*[\\\\/]${FILE_AND_LINE}`, 'i')

/**
 * What Error Tracking gets of a thrown value: its type, its stack frames and
 * the same for its causes. PostHog would otherwise read the message, which can
 * quote a command, a path, a host or a server's answer.
 */
export function reportedException(error: unknown, depth = 0): Error {
  if (!(error instanceof Error)) return new Error('Non-Error value thrown')

  const copy = new Error(NO_MESSAGE)
  const stack = typeof error.stack === 'string' ? error.stack : ''
  // Where the header ends. A message changed after the stack was read is not in
  // it, and then no line can be told apart from the old message.
  const header = error.message || `${error.name}\n`
  const headerAt = stack.indexOf(header)
  const afterHeader = headerAt === -1 ? '' : stack.slice(headerAt + header.length)
  const frames = afterHeader
    .split('\n')
    .filter((line) => STACK_FRAME.test(line))
    .map((line) => redactSecrets(line.replace(LOCAL_FOLDERS, ''), { stackFrame: true }))

  copy.name = error.name
  copy.stack = [error.name, ...frames].join('\n')
  if (error.cause != null && depth < MAX_CAUSE_DEPTH) {
    copy.cause = reportedException(error.cause, depth + 1)
  }

  return copy
}

/**
 * The properties sent with an exception, string values redacted as stack frames
 * are: the error boundary's `componentStack` is one, and a window error's
 * `filename` is a script URL. Flat values only: a nested object or array is
 * sent as it is, so put any free text in a top-level string property.
 */
export function redactedExceptionProperties(
  properties?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!properties) return properties

  return Object.fromEntries(
    Object.entries(properties).map(([key, value]) => [
      key,
      typeof value === 'string' ? redactSecrets(value, { stackFrame: true }) : value,
    ]),
  )
}
