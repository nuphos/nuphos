// Merging the findings of the scanners into one list of ranges.

export type SecretFinding = { kind: string; range: readonly [number, number] }

type Bounds = readonly [number, number]

// When findings overlap, the merged range is labelled with the earliest kind.
const KIND_ORDER = [
  'pem-private-key',
  'aws-access-key-id',
  'jwt',
  'nuphos-token',
  'github-token',
  'slack-token',
  'supabase-key',
  'instabox-api-key',
  'api-key',
  'url-credentials',
  'bearer-token',
  'basic-auth',
  'secret-assignment',
  'secret-flag',
  'secret-phrase',
]

export function kindRank(kind: string): number {
  if (kind === 'high-entropy') return KIND_ORDER.length + 1
  const rank = KIND_ORDER.indexOf(kind)

  return rank === -1 ? KIND_ORDER.length : rank
}

/** The shortest text the entropy sweep reads. */
const RANDOM_MIN = 32

// Ciphertext, an `e2e1.` envelope (nuphos/nuphos#7146), is random by design, so the entropy
// sweep flags every one, and redacting it would destroy it. Token shapes still count inside one:
// text dressed up as an envelope must not hide a key. Its payload holds no `.`, so one envelope
// ends where the next `e2e1.` begins; its payload is at least salt, nonce and tag (44 bytes).
const SEALED =
  /(?<![\w.-])(?:e2e1\.[1-9]\d{0,3}\.[\w-]{59}[\w-]*)+(?<!e2e1(?=\.))(?!(?!e2e1\.)[\w-])/gu

export function sealedSpans(text: string): Bounds[] {
  return Array.from(text.matchAll(SEALED), ({ index, 0: run }): Bounds => [
    index,
    index + run.length,
  ])
}

const byStart = (findings: SecretFinding[]) => findings.toSorted((a, b) => a.range[0] - b.range[0])

/** `all`, where what is found for being random leaves out its sealed parts. */
function besideSealed(all: SecretFinding[], sealed: Bounds[]): SecretFinding[] {
  const spans = sealed.toSorted((a, b) => a[0] - b[0])
  let next = 0

  return byStart(all).flatMap((finding) => {
    const { kind, range } = finding
    let [from] = range

    while ((spans[next]?.[1] ?? Infinity) <= from) next++
    if (kind !== 'high-entropy' || (spans[next]?.[0] ?? Infinity) >= range[1]) return [finding]
    const parts: Bounds[] = []
    let i = next

    while (from < range[1]) {
      const [start, end] = spans[i++] ?? [Infinity, Infinity]

      parts.push([from, Math.min(start, range[1])])
      from = Math.max(from, end)
    }

    return parts
      .filter(([start, end]) => end - start >= RANDOM_MIN)
      .map((part) => ({ kind, range: part }))
  })
}

export function mergeFindings(all: SecretFinding[], sealed: Bounds[] = []): SecretFinding[] {
  const findings = byStart(sealed.length ? besideSealed(all, sealed) : all)
  const merged: SecretFinding[] = []

  for (const finding of findings) {
    const last = merged.at(-1)

    if (!last || finding.range[0] >= last.range[1]) {
      merged.push(finding)
      continue
    }
    merged[merged.length - 1] = {
      kind: kindRank(finding.kind) < kindRank(last.kind) ? finding.kind : last.kind,
      range: [last.range[0], Math.max(last.range[1], finding.range[1])],
    }
  }

  return merged
}
