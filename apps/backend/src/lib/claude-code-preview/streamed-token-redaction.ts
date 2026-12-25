import { ENVELOPE_RUNS } from '@/lib/identity/encryption'
import { redactTokenShapesSync } from '@/lib/secrets/scan'

import { previewTextMetadata } from './preview-text-metadata'
import {
  afterLastToken,
  cutOffToken,
  goesOnIn,
  redactLastTokens,
  redactSignedTokens,
} from './signed-token-redaction'

import type { OpenAbSessionUpdate } from './openab-acp-updates'
import type { PreviewTextMetadata } from './preview-agent-update'

// How a token this backend signs begins. Every JWT starts `eyJ`; an ES256 one, signed with
// an internal-token signer, has another header than this HS256 one.
const TOKEN_STARTS = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.', // b64url of the fixed HS256 JWT header
  'nuphos-runtime-skills-v1.',
]
const SEPARATORS = new Set([' ', '\n', '\r', '\t', '"', "'", '\\'])

/** Where an unfinished token may begin at the end of `text`; text.length when none. */
function pendingTokenStart(text: string): number {
  let run = text.length

  while (run > 0 && !SEPARATORS.has(text[run - 1] ?? ' ')) run--
  const tail = text.slice(run)
  // Sealed text is ciphertext: no token hides in it, whatever its letters spell, and held
  // back it would come out after the next tool call, an envelope split in two. A token glued
  // to it still begins at a word boundary, which inside sealed text is right after a `-`.
  const last = tail.lastIndexOf('e2e1.')
  const sealed = last >= 0 && tail.slice(last).match(ENVELOPE_RUNS)?.[0] === tail.slice(last)

  for (let at = 0; at < tail.length - 1; at++) {
    const rest = tail.slice(at)

    if (sealed && tail[at - 1] !== '-') continue
    // A token's first characters, or the run ending partway into a token's beginning.
    if (TOKEN_STARTS.some((start) => rest.startsWith(start.slice(0, 3)) || start.startsWith(rest)))
      return run + at
  }

  return text.length
}

// A token's first letter is sent when a chunk ends right there.
const SENT_CHARS = 7
// What follows a cut-off token is sent up to here: too short to tell the token from a word.
const SHORT_CHARS = 2
const MARKER = '[redacted]'
// Enough of a replaced run to find the token it ends in.
const RUN_CHARS = 4096

/** Whether another token may have begun in a replaced run, so what follows belongs to it. */
function mayGoOn(run: string): boolean {
  const rest = afterLastToken(run)

  return pendingTokenStart(rest) < rest.length
}

function commonPrefix(a: string, b: string): string {
  let length = 0

  while (length < a.length && a[length] === b[length]) length++

  return a.slice(0, length)
}

const sameOwner = (a?: PreviewTextMetadata, b?: PreviewTextMetadata) =>
  a?.messageId === b?.messageId && a?.phase === b?.phase

function heldBack(emit: (text: string, metadata?: PreviewTextMetadata) => void) {
  // The last characters already sent, or replaced: a token split right after them still matches.
  let sent = ''
  let held = ''
  // A replaced run that reached the end of its piece. What goes on with it is dropped too.
  let run = ''
  // Whether `sent` is a token that a finished turn or a replaced run cut off, and nothing else.
  let cutOff = false
  // How much was sent since the cut.
  let sentAfter = 0
  let messageId: string | undefined
  let sentOwner: PreviewTextMetadata | undefined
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

  const carry = (text: string) => {
    sent = cutOffToken(text)
    cutOff = sent !== ''
    sentAfter = 0
  }
  // Another update or message came: a run ends there, and only a token cut off in it goes on.
  const boundary = () => {
    if (run) carry(afterLastToken(run))
    run = ''
  }
  /** What follows the replaced run in `piece`. */
  const afterRun = (piece: string): string => {
    // Dots alone may be the end of a sentence.
    const dots = /^\.+(?![\w-])/u.test(piece) && !mayGoOn(run)
    const end = dots ? 0 : /^[\w.-]*/u.exec(piece)![0].length

    run = end === piece.length ? (run + piece).slice(-RUN_CHARS) : ''

    return piece.slice(end)
  }

  return {
    boundary,
    push(piece: string, metadata?: PreviewTextMetadata) {
      if (metadata?.messageId !== messageId) boundary()
      messageId = metadata?.messageId
      const text = run ? afterRun(piece) : piece
      const previous = owners.at(-1)

      if (!text) return
      if (previous && sameOwner(previous.metadata, metadata)) previous.length += text.length
      else owners.push({ length: text.length, metadata })
      // Other text is neither held nor replaced because of what came before it.
      if (cutOff) {
        sent = goesOnIn(sent, held + text)
        cutOff = sent !== ''
        if (cutOff && sentAfter + held.length + text.length <= SHORT_CHARS) {
          consume(text)
          sent += text
          sentAfter += text.length

          return
        }
      }
      const raw = sent + held + text
      const all = redactSignedTokens(raw)
      // Shorter than `sent` when a token that began in it was just replaced.
      const context = commonPrefix(sent, all)
      const fresh = all.slice(context.length)

      if (all !== raw) {
        replaceOwners(fresh.length, context !== sent)
        if (all.endsWith(MARKER) && !raw.endsWith(MARKER)) run = raw.slice(-RUN_CHARS)
      }
      // Nothing before a replaced run goes on after it.
      const cut = run ? fresh.length : Math.max(0, pendingTokenStart(all) - context.length)

      held = fresh.slice(cut)
      if (cut > 0) {
        consume(fresh.slice(0, cut))
        sent = (context + fresh.slice(0, cut)).slice(-SENT_CHARS)
        cutOff = false
      }
    },
    flush() {
      const raw = sent + held
      const all = held ? redactLastTokens(raw) : raw
      const context = commonPrefix(sent, all)
      const safe = held ? all.slice(context.length) : ''

      if (all !== raw) replaceOwners(safe.length, context !== sent)
      if (safe) consume(safe, false)
      if (safe.endsWith(MARKER) && !raw.endsWith(MARKER)) run = raw
      else carry(raw)
      held = ''
      boundary()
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
