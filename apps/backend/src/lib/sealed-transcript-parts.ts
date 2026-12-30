// What an end-to-end encrypted team stores of an uploaded part. The server cannot read such a
// team's content, so anything it does not know the meaning of is left out rather than checked.

type Record_ = Record<string, unknown>
type Fields = Record<string, (value: unknown) => boolean>

const text = (value: unknown) => typeof value === 'string'
const number = (value: unknown) => typeof value === 'number'
const time = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)
const oneOf =
  (...values: string[]) =>
  (value: unknown) =>
    values.includes(value as string)

/** Sealed values are listed as `text`: `assertTranscriptSealed` has already held them to it. */
const KNOWN: Record<string, Fields> = {
  text: { text, messageId: text, phase: oneOf('commentary', 'final_answer') },
  reasoning: { text, startedAt: number, completedAt: number },
  'step-start': {},
  'turn-interrupted': {
    id: text,
    reason: oneOf('cancelled', 'timeout', 'error'),
    cause: oneOf('usage_limit', 'auth', 'offline', 'cli'),
    createdAt: time,
    message: text,
  },
  'local-file': { path: text },
  'memory-ingest': {
    id: text,
    sessionId: text,
    kind: oneOf('ok', 'skipped', 'error'),
    createdAt: time,
    text,
  },
}

const known = (value: Record_, fields: Fields): Record_ =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([key, holds]) =>
      holds(value[key]) ? [[key, value[key]]] : [],
    ),
  )

export function knownSealedParts(parts: unknown[]): unknown[] {
  return parts.flatMap((part) => {
    const value = part as Record_
    const type = value.type as string

    // Which memories a reply drew on is the server's to say.
    if (type === 'memory-provenance') return []

    if (type === 'data-steering')
      return [{ type, data: known(value.data as Record_, { id: text, text }) }]
    const fields = KNOWN[type]

    // Tool calls are kept as sent: what they are given is not sealed yet, only their results.
    return [fields ? { type, ...known(value, fields) } : part]
  })
}
