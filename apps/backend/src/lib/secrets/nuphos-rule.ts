// Our own scan for what secretlint's recommended preset does not cover: Nuphos
// tokens, the loose key shapes we redact even when the preset's checksum or
// parse validation would let a fake-looking one through, and (in contextual
// mode) assignments, auth headers, CLI flags and the high-entropy sweep.
//
// Bias: over-redact. A false positive costs a little readability; a false
// negative welds a live credential into storage we cannot purge.
//
// The backend runs this over whole inputs, so every pattern must stay linear:
// a part that can restart at each position of a long run (a key-name suffix,
// a URL scheme) is bounded, and the values, which only consume, are not.

import { AWS_SECRET_BOUNDARY, AWS_SECRET_JOINT, AWS_SECRET_NAMES } from './aws-secret-names.ts'
import { shannonEntropy } from './entropy.ts'
import { namedKeys } from './named-keys.ts'
import { percentViews } from './percent-view.ts'
import { PROVIDER_SHAPES } from './provider-shapes.ts'
import { ASSIGNMENTS } from './secret-assignment.ts'
import { arriving, atTokenStart, shapeRanges } from './token-start.ts'

import type { NuphosFinding, ShapesInText } from './shapes-in-text.ts'
import type { Range, Shape, TokenShape } from './token-start.ts'

export type NuphosRuleOptions = {
  /** Also report context-dependent secrets: assignments, headers, flags, entropy. */
  contextual?: boolean
  /** Also report a lone PEM BEGIN line, as key material that was cut off. */
  pemHeaders?: boolean
  /** Leave out keys joined to a name in front of them. */
  unjoined?: boolean
  /** Remembers what was found in a text, for one that is read with and without names. */
  shapesIn?: ShapesInText
}

// A capital or a digit tells a key from a class name such as `sk-admin-sidebar-navigation`.
const prefixedKey = (prefix: string) =>
  atTokenStart(new RegExp(String.raw`sk-(?:${prefix})-(?=[a-z_-]{0,64}[A-Z0-9])[\w-]{20,}`, 'dg'))

const SK_ARRIVING = arriving(['sk-'], String.raw`[\w-]`)

// Unambiguous token shapes: safe to apply to any text without hiding prose,
// ids or commit hashes the way the contextual rules and entropy sweep can.
const TOKEN_SHAPES: TokenShape[] = [
  {
    kind: 'pem-private-key',
    // The body stops at the next BEGIN line and is capped well above an
    // 8192-bit RSA key, so many unclosed BEGIN lines stay cheap.
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[^-]|-(?!----BEGIN )){0,16384}?-----END [A-Z0-9 ]*PRIVATE KEY-----/dg,
    arriving: null,
  },
  {
    kind: 'aws-access-key-id',
    pattern: atTokenStart(/(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/dg),
    arriving: arriving(['AKIA', 'ASIA'], '[0-9A-Z]', '{0,16}'),
  },
  // The secret key and session token have no shape of their own, so they are
  // caught by their names.
  {
    kind: 'aws-secret',
    pattern: atTokenStart(
      new RegExp(
        String.raw`(?:${AWS_SECRET_NAMES.join('|')})${AWS_SECRET_JOINT}([a-z0-9/+=]{40,})`,
        'dgi',
      ),
      AWS_SECRET_BOUNDARY,
    ),
    group: 1,
    arriving: null,
  },
  // A session token printed on its own: STS tokens begin with a fixed prefix.
  {
    kind: 'aws-secret',
    pattern: atTokenStart(/(?:IQoJb3JpZ2lu|F[Qw]oGZXIvYXdz)[A-Za-z0-9/+=]{40,}/dg),
    arriving: arriving(['IQoJb3JpZ2lu', 'FQoGZXIvYXdz', 'FwoGZXIvYXdz'], '[A-Za-z0-9/+=]'),
  },
  // PostHog personal API keys and feature flag secure keys (phc_ is public).
  {
    kind: 'posthog-key',
    pattern: atTokenStart(/ph[sx]_[A-Za-z0-9]{30,}/dg),
    arriving: arriving(['phs_', 'phx_'], '[A-Za-z0-9]'),
  },
  // An unbounded header starts only at the head of a token run: from every
  // `eyJ` inside one (as in `eyJ-eyJ-...`) the scan would re-read the run,
  // which is quadratic. After a hyphen (`session-<jwt>`) the header is capped
  // instead, well above a real one, so each restart reads a bounded span.
  {
    kind: 'jwt',
    pattern: atTokenStart(
      /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/dg,
      '(?<![A-Za-z0-9_-])',
    ),
    arriving: arriving(['eyJ'], String.raw`[\w.-]`),
  },
  {
    kind: 'jwt',
    pattern: /(?<=-)eyJ[A-Za-z0-9_-]{8,512}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/dg,
    arriving: arriving(['eyJ'], String.raw`[\w.-]`),
  },
  // The start of every JWT Nuphos signs, and of a skills token, is long enough to tell one inside
  // a word too, and one whose last part is short. `eyJ` alone is not:
  // `keyJsonParser.internal.parse` has it.
  {
    kind: 'jwt',
    pattern: /eyJhbGciOi[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/dg,
    arriving: { ...arriving(['eyJhbGciOi'], String.raw`[\w.-]`), inWord: true },
  },
  // What a turn's agent reads its skills with.
  {
    kind: 'nuphos-token',
    pattern: /nuphos-runtime-skills-v1\.[\w.-]+/dg,
    arriving: { ...arriving(['nuphos-runtime-skills-v1.'], String.raw`[\w.-]`), inWord: true },
  },
  // Nuphos sign-in sessions (nus_) and CLI tokens (nup_).
  {
    kind: 'nuphos-token',
    pattern: atTokenStart(/nu[ps]_[A-Za-z0-9_-]{20,}/dg),
    arriving: arriving(['nup_', 'nus_'], String.raw`[\w-]`),
  },
  // Supabase access tokens, personal and OAuth, and secret API keys (sb_publishable_ is public).
  {
    kind: 'supabase-key',
    pattern: atTokenStart(/(?:sbp_(?:oauth_)?|sb_secret_)[A-Za-z0-9_-]{20,}/dg),
    arriving: arriving(['sbp_', 'sb_secret_'], String.raw`[\w-]`),
  },
  {
    kind: 'github-token',
    pattern: atTokenStart(/gh[pousr]_[A-Za-z0-9]{20,}/dg),
    arriving: arriving(['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'], '[A-Za-z0-9]'),
  },
  {
    kind: 'slack-token',
    // `sb` or `ghp` before an underscore is where the next token starts, not the end of this one.
    pattern: atTokenStart(/(?:xox[baoprs]|xapp)-[A-Za-z0-9-]{10,}(?:\b|(?=_)(?<!-[a-z]{2,3}))/dg),
    arriving: arriving(
      ['xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-', 'xoxo-', 'xapp-'],
      '[A-Za-z0-9-]',
    ),
  },
  // InstaBox API keys: `ibk_` and 52 characters (InstaBox's malformed_key docs).
  {
    kind: 'instabox-api-key',
    pattern: atTokenStart(/ibk_[A-Za-z0-9]{52}(?![A-Za-z0-9])/dg),
    arriving: arriving(['ibk_'], '[A-Za-z0-9]', '{0,52}'),
  },
  // OpenAI-compatible keys without the marker the preset's openai rule requires.
  // Trailing -/_ segments belong to the key; stopping at the first one would
  // leave a suffix too short for the entropy sweep to catch.
  {
    kind: 'api-key',
    pattern: atTokenStart(/sk-[A-Za-z0-9]{20,}(?:[-_][A-Za-z0-9]+)*/dg),
    arriving: SK_ARRIVING,
  },
  // The prefixes OpenAI, Anthropic and OpenRouter issue keys under, named as the preset names them.
  { kind: 'openai', pattern: prefixedKey('proj|svcacct|admin'), arriving: SK_ARRIVING },
  {
    kind: 'anthropic',
    pattern: prefixedKey(String.raw`ant-[a-z]{2,12}\d{0,4}`),
    arriving: SK_ARRIVING,
  },
  { kind: 'openrouter', pattern: prefixedKey(String.raw`or-v\d`), arriving: SK_ARRIVING },
  // xAI and Google model keys, which the preset does not know.
  {
    kind: 'xai',
    pattern: atTokenStart(/xai-(?:token-)?[A-Za-z0-9]{32,}/dg),
    arriving: arriving(['xai-token-', 'xai-'], '[A-Za-z0-9]'),
  },
  // Capped: a `-` in the body lets the shape restart inside itself.
  {
    kind: 'google-api-key',
    pattern: atTokenStart(/AIza[\w-]{35,128}/dg),
    arriving: arriving(['AIza'], String.raw`[\w-]`),
  },
  {
    kind: 'google-api-key',
    pattern: atTokenStart(/AQ\.Ab[\w-]{30,}/dg),
    arriving: arriving(['AQ.Ab'], String.raw`[\w-]`),
  },
  ...PROVIDER_SHAPES,
]

const namedKeysIn = namedKeys(TOKEN_SHAPES)

/** How each token shape ends a text it is still arriving in. */
export const ARRIVING_TOKENS = TOKEN_SHAPES.flatMap((shape) => shape.arriving ?? [])

const PEM_HEADER: Shape = {
  kind: 'pem-private-key',
  pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/dg,
}

const CONTEXTUAL: Shape[] = [
  {
    // scheme://user:password@host keeps the user. The lookahead skips a value
    // that IS a whole placeholder, so redacted text stays at zero matches; a
    // password merely prefixed with "[REDACTED" still matches.
    kind: 'url-credentials',
    pattern: /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:@/]+:(?!\[REDACTED:[a-z0-9-]+\]@)([^\s@/]+)@/dgi,
    group: 1,
  },
  { kind: 'bearer-token', pattern: atTokenStart(/Bearer\s+([A-Za-z0-9._~+/=-]{12,})/dg), group: 1 },
  // Basic payloads are often ~20 chars, below the entropy sweep's floor.
  { kind: 'basic-auth', pattern: atTokenStart(/Basic\s+([A-Za-z0-9+/=]{8,})/dg), group: 1 },
  ...ASSIGNMENTS,
  {
    // --token xxx / --password=xxx. Same whole-placeholder lookahead as above.
    kind: 'secret-flag',
    pattern:
      // eslint-disable-next-line sonarjs/regex-complexity -- the exact-placeholder idempotency lookahead pushes past the threshold; dropping flag names or value forms to get under it would leak real credentials
      /--(?:token|password|passwd|secret|api-key|client-secret|access-key|private-key)[= ](?!\[REDACTED:[a-z0-9-]+\](?!\S))("[^"]+"|'[^']+'|[^\s"']+)/dgi,
    group: 1,
  },
  {
    // "API key <value> expired", "invalid token <value>": prose that names a
    // key without `=` or `:`. The value must hold a digit, so the words that
    // follow "key" in an ordinary sentence stay readable, and start with a
    // word character, so "the secret /run/secrets/db1" (a path) does too. The
    // gap stays on one line. A heuristic: values under 16 characters, or cut by
    // a character outside the set (`@`, `:`, `$`), are not caught.
    kind: 'secret-phrase',
    pattern: atTokenStart(
      /(?:(?:api|access|secret)[ _-]?key|token|password|secret)[ \t]+(?!\[REDACTED)(?=[\w.~+/=-]*\d)(\w[\w.~+/=-]{15,})/dgi,
    ),
    group: 1,
  },
]

// Secretlint has no generic detector, and a provider the preset does not know
// still issues long random tokens. Tuned to skip prose, paths and hex ids.
const ENTROPY_CANDIDATE = /\b[A-Za-z0-9+/=_-]{32,}\b/g
const ENTROPY_THRESHOLD_BITS = 4.5

// One pass over sorted ranges, so a dense input stays linear in its length.
function maskRanges(text: string, ranges: Range[]): string {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  let out = ''
  let copiedUntil = 0

  for (const [start, end] of sorted) {
    if (end <= copiedUntil) continue
    const from = Math.max(start, copiedUntil)

    out += text.slice(copiedUntil, from) + ' '.repeat(end - from)
    copiedUntil = end
  }

  return out + text.slice(copiedUntil)
}

// Entropy runs over the text with every earlier finding blanked out, so a
// candidate cannot swallow the key name in front of an assignment's value.
function entropyRanges(text: string, found: Range[]): Range[] {
  const masked = maskRanges(text, found)

  return [...masked.matchAll(ENTROPY_CANDIDATE)].flatMap((match) => {
    const candidate = match[0]

    // sha256/uuid-like lowercase hex is metadata we WANT readable.
    if (/^[a-f0-9-]+$/.test(candidate)) return []
    if (shannonEntropy(candidate) < ENTROPY_THRESHOLD_BITS) return []

    return [[match.index, match.index + candidate.length] as const]
  })
}

const shapeFindings = (text: string, shapes: Shape[]): NuphosFinding[] =>
  shapes.flatMap((shape) => shapeRanges(text, shape).map((range) => ({ kind: shape.kind, range })))

/**
 * Everything the rule reports, in one linear pass. The backend calls this
 * directly on whole inputs: secretlint drops duplicate messages by comparing
 * every pair, which a dense input would make quadratic.
 */
export function findNuphosSecrets(text: string, options: NuphosRuleOptions): NuphosFinding[] {
  const shapes = [
    ...TOKEN_SHAPES,
    ...(options.pemHeaders ? [PEM_HEADER] : []),
    ...(options.contextual ? CONTEXTUAL : []),
  ]
  const findings = options.shapesIn?.found.get(text) ?? shapeFindings(text, shapes)

  options.shapesIn?.found.set(text, findings)
  const named = options.unjoined ? [] : namedKeysIn(text)

  if (!options.contextual) return [...findings, ...named]
  // The sweep still reads a key together with its name: the name can be random too.
  const entropy = entropyRanges(
    text,
    findings.map((finding) => finding.range),
  ).map((range) => ({ kind: 'high-entropy', range }))

  const carried = percentViews(text).flatMap((view) =>
    shapeFindings(view.text, shapes).map(({ kind, range }) => ({
      kind,
      range: view.toOriginal(range),
    })),
  )

  return [...findings, ...named, ...entropy, ...carried]
}
