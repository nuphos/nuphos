import { endsSealed, isEnvelope } from '@/lib/identity/encryption'
import { redactTokenShapesIn } from '@/lib/secrets/scan-value'

import { failClosed } from './fail-closed-text'
import { previewTextMetadata } from './preview-text-metadata'
import {
  afterLastToken,
  cutOffToken,
  goesOnIn,
  redactLastTokens,
  redactSignedTokens,
} from './signed-token-redaction'
import { streamedKeyShapes } from './streamed-keys'
import { createTerminalOutputRedactor } from './terminal-output'
import { commonPrefix, textOwners } from './text-owners'

import type { TextStream } from './fail-closed-text'
import type { OpenAbSessionUpdate } from './openab-acp-updates'
import type { PreviewTextMetadata } from './preview-agent-update'
import type { TerminalOutputRedactor } from './terminal-output'
import type { EmitText } from './text-owners'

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
  const sealed = endsSealed(tail)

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

function heldBack(emit: EmitText) {
  const owners = textOwners(emit)
  // The last characters already sent, or replaced: a token split right after them still matches.
  let sent = ''
  let held = ''
  // A replaced run that reached the end of its piece. What goes on with it is dropped too.
  let run = ''
  // Whether `sent` is a token that a finished turn or a replaced run cut off, and nothing else.
  let cutOff = false
  // Whether that token already has its marker, in the same message.
  let marked = false
  // How much was sent since the cut.
  let sentAfter = 0
  // What may still go out unread after cut-off tokens. Other text or a flush renews it.
  let allowance = SHORT_CHARS
  let messageId: string | undefined

  const carry = (text: string) => {
    sent = cutOffToken(text)
    cutOff = sent !== ''
    marked = false
    sentAfter = 0
  }
  // Another update or message came: a run ends there, and only a token cut off in it goes on.
  const boundary = () => {
    if (run) {
      carry(afterLastToken(run))
      marked = true
    }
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
      if (metadata?.messageId !== messageId) {
        boundary()
        marked = false
      }
      messageId = metadata?.messageId
      const text = run ? afterRun(piece) : piece

      if (!text) return
      owners.add(text.length, metadata)
      // Other text is neither held nor replaced because of what came before it.
      if (cutOff) {
        sent = goesOnIn(sent, held + text)
        cutOff = sent !== ''
        if (cutOff && held.length + text.length <= allowance) {
          owners.consume(text)
          sent += text
          sentAfter += text.length
          allowance -= text.length

          return
        }
      }
      const raw = sent + held + text
      const all = redactSignedTokens(raw)
      // The rest of a token that has its marker gets no second one.
      const goesOn = marked && cutOff && sentAfter === 0 && all.startsWith(MARKER)
      // Shorter than `sent` when a token that began in it was just replaced.
      const context = goesOn ? MARKER : commonPrefix(sent, all)
      const fresh = all.slice(context.length)

      if (all !== raw) {
        owners.replace(fresh.length, context !== sent)
        if (all.endsWith(MARKER) && !raw.endsWith(MARKER)) run = raw.slice(-RUN_CHARS)
      }
      // Nothing before a replaced run goes on after it.
      const cut = run ? fresh.length : Math.max(0, pendingTokenStart(all) - context.length)

      held = fresh.slice(cut)
      if (cut > 0 || goesOn) {
        owners.consume(fresh.slice(0, cut))
        sent = (context + fresh.slice(0, cut)).slice(-SENT_CHARS)
        cutOff = false
        if (all === raw) allowance = SHORT_CHARS
      }
    },
    flush() {
      const raw = sent + held
      const all = held ? redactLastTokens(raw) : raw
      const context = commonPrefix(sent, all)
      const safe = held ? all.slice(context.length) : ''

      if (all !== raw) owners.replace(safe.length, context !== sent)
      if (safe) owners.consume(safe, false)
      if (safe.endsWith(MARKER) && !raw.endsWith(MARKER)) run = raw
      else carry(raw)
      held = ''
      boundary()
      marked = false
      allowance = SHORT_CHARS
    },
  }
}

/** Signed tokens first, so each keeps its own marker, then every other known key shape. */
const withoutKeys = (emit: EmitText) => failClosed(checkedForKeys, emit)

function checkedForKeys(emit: EmitText): TextStream {
  const shapes = streamedKeyShapes(emit)
  const signed = heldBack((text, metadata) => {
    shapes.push(text, metadata)
  })

  return {
    push: (text, metadata) => {
      signed.push(text, metadata)
    },
    boundary: () => {
      signed.boundary()
      shapes.boundary()
    },
    flush: (goesOn) => {
      signed.flush()
      shapes.flush(goesOn)
    },
  }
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

const sessionTerminalRedactors = new WeakMap<object, TerminalOutputRedactor>()

/** Shared per-session terminal redactor so prompt and autonomous updates share stream state. */
export function sessionTerminalRedactor(session: object): TerminalOutputRedactor {
  let redactor = sessionTerminalRedactors.get(session)

  if (!redactor) {
    redactor = createTerminalOutputRedactor(withoutKeys)
    sessionTerminalRedactors.set(session, redactor)
  }

  return redactor
}

/**
 * Wraps a session-update handler so streamed agent text and thoughts never
 * carry a backend token or a known key shape, even one split across chunks.
 * Only text that may begin one is held, and it stays held across other updates
 * until it resolves, the turn ends, or flush() is called. While `sealed` says the
 * team is end-to-end encrypted, a piece that is nothing but ciphertext goes out as
 * it came, and plaintext live terminal output is never emitted.
 */
export function redactStreamedUpdates(
  handler: (update: OpenAbSessionUpdate) => void,
  sealed: () => boolean = () => false,
  allowPlaintextTerminal: () => boolean = () => !sealed(),
  terminals: TerminalOutputRedactor = createTerminalOutputRedactor(withoutKeys),
) {
  const text = withoutKeys((value, metadata) => {
    handler({ kind: 'text', text: value, ...metadata })
  })
  const thought = withoutKeys((value) => {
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
        if (sealed() && isEnvelope(update.text)) {
          text.flush(true)
          handler(update)
        } else text.push(update.text, previewTextMetadata(update))
      } else if (update.kind === 'agent' && update.update.kind === 'thought') {
        text.boundary()
        if (sealed() && isEnvelope(update.update.text)) {
          thought.flush(true)
          handler(update)
        } else thought.push(update.update.text)
      } else if (update.kind === 'agent' && update.update.kind === 'tool') {
        text.boundary()
        thought.boundary()
        const { terminalOutput, ...rest } = update.update
        const finished = rest.status === 'completed' || rest.status === 'failed'
        // Before the rest is checked: that may throw, and the next piece is read as going on from this one.
        const safe =
          terminalOutput && !finished
            ? terminals.redact(rest.toolCallId, terminalOutput)
            : undefined
        const redactedTool = redactTokenShapesIn(rest, sealed())

        if (finished) terminals.finish(rest.toolCallId)
        handler({
          kind: 'agent',
          update:
            safe && allowPlaintextTerminal()
              ? { ...redactedTool, terminalOutput: safe }
              : redactedTool,
        })
      } else {
        const ends = turnEnds(update)

        if (ends) flush()
        // The state of a turn that goes on is not shown between two pieces of its text.
        if (ends || update.kind !== 'agent' || update.update.kind !== 'runtime-state') {
          text.boundary()
          thought.boundary()
        }
        // Every other update arrives whole.
        handler(redactTokenShapesIn(update, sealed()))
      }
    },
    flush,
  }
}
