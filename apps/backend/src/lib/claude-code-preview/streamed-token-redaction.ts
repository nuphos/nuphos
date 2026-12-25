import { ENVELOPE_RUNS } from '@/lib/identity/encryption'
import { redactTokenShapesSync } from '@/lib/secrets/scan'
import { ESCAPE_CHARS, atTokenStart } from '@/lib/secrets/token-start'

import { redactSignedTokens } from './mcp-token'
import { previewTextMetadata } from './preview-text-metadata'
import { MARKER, replacedRun } from './replaced-run'

import type { OpenAbSessionUpdate } from './openab-acp-updates'
import type { PreviewTextMetadata } from './preview-agent-update'

// How a token this backend signs begins. Every JWT starts `eyJ`; an ES256 one, signed with
// an internal-token signer, has another header than this HS256 one.
const TOKEN_STARTS = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.', // b64url of the fixed HS256 JWT header
  'nuphos-runtime-skills-v1.',
]
const SEPARATORS = new Set([' ', '\n', '\r', '\t', '"', "'", '\\'])

/** Where an unfinished token may begin at the end of `text`, from `earliest` on; text.length when none. */
function pendingTokenStart(text: string, earliest = 0): number {
  let run = text.length

  while (run > 0 && !SEPARATORS.has(text[run - 1] ?? ' ')) run--
  const tail = text.slice(run)
  // Sealed text is ciphertext: no token hides in it, whatever its letters spell, and held
  // back it would come out after the next tool call, an envelope split in two. A token glued
  // to it still begins at a word boundary, which inside sealed text is right after a `-`.
  const last = tail.lastIndexOf('e2e1.')
  const sealed = last >= 0 && tail.slice(last).match(ENVELOPE_RUNS)?.[0] === tail.slice(last)

  for (let at = Math.max(0, earliest - run); at < tail.length - 1; at++) {
    const rest = tail.slice(at)

    if (sealed && tail[at - 1] !== '-') continue
    // A token's first characters, or the run ending partway into a token's beginning.
    if (TOKEN_STARTS.some((start) => rest.startsWith(start.slice(0, 3)) || start.startsWith(rest)))
      return run + at
  }

  return text.length
}

// A token's first character is sent when a chunk ends right there, and an escape may precede it.
const SENT_CHARS = ESCAPE_CHARS + 1
// Each remembered start is scanned again for every piece. Past this many in one run, the
// whole run is replaced.
const MAX_STARTS = 8

// Where a token has begun, or its first letters at the end of the text.
const BEGUN = atTokenStart(/eyJ|nup|(?:(?:ey?|nu?)$)/gu)

/** Whether `text` begins a token, or stops partway into a token's beginning. */
const mayBegin = (text: string) =>
  text.startsWith('eyJ') ||
  TOKEN_STARTS.some((start) => text.startsWith(start) || start.startsWith(text))

/** Whether a token may have begun in `last` and go on in `next`. */
function goesOn(last: string, next: string): boolean {
  const all = last + next
  const start = last.length - last.split(/[^\w.-]/u).at(-1)!.length
  const end = last.length + /^[\w.-]*/u.exec(next)![0].length

  if (end === last.length) return false

  return [...all.matchAll(BEGUN)].some(
    ({ index }) => index >= start && index < last.length && mayBegin(all.slice(index, end)),
  )
}

function commonPrefix(a: string, b: string): string {
  let length = 0

  while (length < a.length && a[length] === b[length]) length++

  return a.slice(0, length)
}

/**
 * `text` without its tokens. A token may also begin where a piece did, `left` characters
 * from the end, though the text before it runs into it. `starts` has the earliest first.
 */
function withoutTokens(text: string, starts: readonly number[]): string {
  const whole = redactSignedTokens(text)

  if (starts.length === 0) return whole

  const same = whole === text ? text.length : commonPrefix(text, whole).length

  for (const left of starts) {
    const at = text.length - left
    const rest = text.slice(at)
    const clean = redactSignedTokens(rest)

    // A token found earlier may be the one that goes on here.
    if (at <= same && clean !== rest) return redactSignedTokens(text.slice(0, at)) + clean
  }

  return whole
}

const sameOwner = (a?: PreviewTextMetadata, b?: PreviewTextMetadata) =>
  a?.messageId === b?.messageId && a?.phase === b?.phase

function heldBack(emit: (text: string, metadata?: PreviewTextMetadata) => void) {
  // The last characters already sent: a token split right after them still matches.
  let sent = ''
  let held = ''
  let sentOwner: PreviewTextMetadata | undefined
  let messageId: string | undefined
  // Something else came after the last text, so the next piece starts afresh.
  let interrupted = false
  // Where a piece began that may be the start of a token, counted from the end of `held`.
  // Its first character may be sent already.
  let starts: number[] = []
  const replaced = replacedRun()
  let owners: { length: number; metadata?: PreviewTextMetadata }[] = []
  const consume = (value: string, remember = true) => {
    let from = 0

    while (from < value.length) {
      const owner = owners[0]
      const length = Math.min(owner?.length ?? value.length, value.length - from)

      emit(value.slice(from, from + length), owner?.metadata)
      if (remember) sentOwner = owner?.metadata
      from += length
      if (owner) {
        owner.length -= length
        if (owner.length === 0) owners.shift()
      }
    }
  }
  const replaceOwners = (length: number, borrowedContext = false) => {
    const first = owners[0]?.metadata
    const same =
      owners.every((owner) => sameOwner(owner.metadata, first)) &&
      (!borrowedContext || sameOwner(sentOwner, first))

    // Mixed redacted text stays unphased; no source-message classification is guessed.
    owners = length ? [{ length, metadata: same ? first : undefined }] : []
  }

  const flush = (between = false) => {
    // The first character of a held token may be sent already.
    const raw = sent + held
    const all = withoutTokens(raw, starts)
    const context = commonPrefix(sent, all)
    const safe = held ? all.slice(context.length) : ''

    held = ''
    if (all !== raw) replaceOwners(safe.length, context !== sent)
    if (safe) consume(safe, between)
    // Within a turn, an escape may go on in the next text and end right before a token.
    sent = between ? (context + safe).slice(-SENT_CHARS) : ''
    starts = []
    if (!between) replaced.clear()
  }
  /** Sends a marker for the held run, which goes on in `text`, and returns what follows it. */
  const replaceRun = (text: string): string => {
    replaced.begin(held)
    held = ''
    starts = []
    replaceOwners(MARKER.length)
    consume(MARKER)
    sent = ''

    return replaced.after(text)
  }

  return {
    flush,
    boundary: () => {
      interrupted = true
    },
    push(piece: string, metadata?: PreviewTextMetadata) {
      const startsAfresh = piece.length > 0 && (interrupted || metadata?.messageId !== messageId)

      if (startsAfresh) replaced.boundary()
      const rest = replaced.after(piece)
      // A whole token is replaced even when the previous piece ends in a letter.
      let text = redactSignedTokens(rest)

      replaced.note(rest, text)
      if (startsAfresh) {
        const lasts = [sent + held, ...starts.map((left) => (sent + held).slice(-left))]

        if (!lasts.some((last) => goesOn(last, text))) flush(true)
        messageId = metadata?.messageId
        interrupted = false
      }
      // Text that reads like a token's start may still be the middle of the held one.
      const begins = text.length > 0 && mayBegin(text)

      if (begins && starts.length >= MAX_STARTS) text = replaceRun(text)
      if (starts.length > 0) starts = starts.map((left) => left + text.length)
      if (begins && text) starts.push(text.length)
      const previous = owners.at(-1)

      if (text.length) {
        if (previous && sameOwner(previous.metadata, metadata)) previous.length += text.length
        else owners.push({ length: text.length, metadata })
      }
      const raw = sent + held + text

      if (starts.length > 0) starts = starts.filter((left) => mayBegin(raw.slice(-left)))
      const later = replaced.clean(raw)

      if (later !== raw) starts = starts.map((left) => left + later.length - raw.length)
      const all = withoutTokens(later, starts)

      replaced.note(raw, all)
      // Shorter than `sent` when a token that began in it was just replaced.
      const context = commonPrefix(sent, all)
      const fresh = all.slice(context.length)
      const begin = pendingTokenStart(all, context.length - 1)
      const cut = Math.max(0, begin - context.length)

      if (all !== raw) replaceOwners(fresh.length, context !== sent)
      held = fresh.slice(cut)
      if (starts.length > 0) starts = starts.filter((n) => n > 0 && n <= held.length + 1)
      // Held text may be a token too, though it began inside a piece, right after a letter.
      if (all.length - begin > (starts[0] ?? 0) && mayBegin(all.slice(begin)))
        starts.unshift(all.length - begin)
      if (cut > 0) {
        consume(fresh.slice(0, cut))
        sent = (context + fresh.slice(0, cut)).slice(-SENT_CHARS)
      }
    },
  }
}

function mapStrings(value: unknown): unknown {
  if (typeof value === 'string') return redactTokenShapesSync(value)
  if (Array.isArray(value)) return value.map(mapStrings)
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, mapStrings(inner)]))
}

// Tool calls and runtime snapshots carry command lines and terminal output,
// where an agent may print a key by mistake. Each update arrives whole.
function withoutKeyShapes(update: OpenAbSessionUpdate): OpenAbSessionUpdate {
  const json = JSON.stringify(update)

  return redactTokenShapesSync(json) === json ? update : (mapStrings(update) as OpenAbSessionUpdate)
}

const ENDED_PHASES = new Set(['failed', 'resume_failed', 'interrupted'])

function snapshotEnds(update: OpenAbSessionUpdate): boolean {
  if (update.kind !== 'agent' || update.update.kind !== 'runtime-state') return false
  const { state, phase = '' } = update.update.snapshot

  return state === 'idle' || state === 'interrupted' || ENDED_PHASES.has(phase)
}

// A completion, an interruption, or the runtime thread leaving `active`.
const turnEnds = (update: OpenAbSessionUpdate) =>
  snapshotEnds(update) ||
  update.kind === 'complete' ||
  update.kind === 'interrupted' ||
  (update.kind === 'status' && update.status !== 'active')

/**
 * Wraps a session-update handler so streamed agent text and thoughts never
 * carry a backend token, even one split across chunks. Only text that may
 * begin a token is held, and it stays held across other updates until the
 * token resolves, the turn ends, or flush() is called.
 */
export function redactStreamedUpdates(handler: (update: OpenAbSessionUpdate) => void) {
  const text = heldBack((value, metadata) => {
    handler({ kind: 'text', text: value, ...metadata })
  })
  const thought = heldBack((value) => {
    handler({ kind: 'agent', update: { kind: 'thought', text: value } })
  })
  const flush = () => {
    text.flush()
    thought.flush()
  }

  return {
    deliver: (update: OpenAbSessionUpdate) => {
      if (update.kind === 'text') {
        thought.boundary()
        text.push(update.text, previewTextMetadata(update))
      } else if (update.kind === 'agent' && update.update.kind === 'thought') {
        text.boundary()
        thought.push(update.update.text)
      } else {
        if (turnEnds(update)) flush()
        text.boundary()
        thought.boundary()
        handler(withoutKeyShapes(update))
      }
    },
    flush,
  }
}
