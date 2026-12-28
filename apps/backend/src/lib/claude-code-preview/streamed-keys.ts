import { replaceFindings } from '../secrets/scan-sync.ts'
import { mergeFindings } from '../secrets/scan-merge.ts'
import { codesIn, codeSoFar, hasCode, withoutCodes } from '../secrets/terminal-codes.ts'

import { failClosed } from './fail-closed-text.ts'
import { keyShapeReader, readsOnAlike } from './streamed-key-shapes.ts'
import { textOwners } from './text-owners.ts'

import type { TextStream } from './fail-closed-text.ts'
import type { FoundKey, KeyShapeReader } from './streamed-key-shapes.ts'
import type { EmitText, PreviewTextMetadata } from './text-owners.ts'
import type { ShapesInText } from '../secrets/shapes-in-text.ts'

// How far the reading without terminal codes may stay behind. Codes have no bound of their own.
const MAX_BEHIND = 65_536
// With this much held, a few more characters wait until they are worth reading it all again.
const LONG_HELD = 1024
const WORTH_READING = 1 / 8
// More than the text that tells a key from what stands before it.
const LAST_SHOWN_CHARS = 1024

/**
 * Reads on from where `plain` is, without the terminal codes in the text. What it finds and how far
 * it has decided are given as places in the text with them.
 */
function codelessReader(joined: boolean, shapesIn: ShapesInText, plain: KeyShapeReader) {
  const reader = keyShapeReader(joined, shapesIn, plain.state())
  // Every code that is not shown yet, at its place in the text without them, with the length of all
  // codes up to and including it.
  let codes: { at: number; through: number }[] = []
  let shownCodes = 0
  let total = reader.total()
  // The beginning of a code that ends the text so far, and the text that comes next.
  let unfinished = ''
  let next = ''
  const arrived = () => reader.total() + next.length

  /** Where the character at `at` of the text without codes stands in the text. */
  const original = (at: number) => {
    let before = 0
    let end = codes.length

    while (before < end) {
      const middle = (before + end) >> 1

      if (codes[middle]!.at <= at) before = middle + 1
      else end = middle
    }

    return at + (codes[before - 1]?.through ?? shownCodes)
  }
  const settle = () => {
    if (next) reader.push(next)
    next = ''
  }
  const read = (text: string) => {
    const found = codesIn(text)
    const start = arrived()
    const added = withoutCodes(text, found)
    const earlier = codes.at(-1)?.through ?? shownCodes
    let removed = 0

    for (const { at, length } of found) {
      codes.push({ at: start + at - removed, through: earlier + removed + length })
      removed += length
    }
    // Has an effect only after an interruption, when nothing waits in `next`.
    reader.begin(added)
    next += added
  }

  return {
    boundary() {
      settle()
      reader.boundary()
    },
    release() {
      settle()
      reader.release()
    },
    begin(text: string) {
      const all = unfinished + text
      const end = codeSoFar(all)

      total += text.length
      unfinished = all.slice(end)
      read(all.slice(0, end))
    },
    push() {
      const { held, interrupted, early } = reader.state()
      const waits = held.length > LONG_HELD && !interrupted && !early

      if (!waits || next.length > held.length * WORTH_READING) settle()
    },
    flush() {
      read(unfinished)
      settle()
      unfinished = ''
      reader.flush()
    },
    /** What stands behind all that was decided may be shown, also the beginning of a code. */
    decided: () => (reader.decided() === arrived() ? total : original(reader.decided())),
    take: (): FoundKey[] =>
      reader
        .take()
        // Where codes that were shown stood is not known any more.
        .filter(({ late }) => !late)
        .map(({ kind, range: [from, to], late }) => ({
          kind,
          range: [original(from), original(to - 1) + 1],
          late,
        })),
    /** Codes before `shown` are not looked up again. */
    forget(shown: number) {
      let gone = 0

      for (const { at, through } of codes) {
        if (at + through > shown) break
        shownCodes = through
        gone++
      }
      codes = codes.slice(gone)
    },
    agreesWith: (other: KeyShapeReader) =>
      !unfinished && !next && readsOnAlike(reader.state(), other.state()),
  }
}

/**
 * Reads text as it is and, while it has terminal codes, also without them; `joined`: also the
 * keys joined to a name in front of them.
 */
function keyReading(joined: boolean, shapesIn: ShapesInText) {
  const plain = keyShapeReader(joined, shapesIn)
  let codeless: ReturnType<typeof codelessReader> | undefined

  return {
    boundary() {
      plain.boundary()
      codeless?.boundary()
    },
    flush() {
      plain.flush()
      codeless?.flush()
    },
    begin(text: string) {
      if (!codeless && (hasCode(text) || codeSoFar(text) < text.length))
        codeless = codelessReader(joined, shapesIn, plain)
      plain.begin(text)
      codeless?.begin(text)
    },
    push(text: string) {
      plain.push(text)
      codeless?.push()
      if (codeless && plain.decided() - codeless.decided() > MAX_BEHIND) codeless.release()
    },
    take: () => [...plain.take(), ...(codeless?.take() ?? [])],
    decided: () => Math.min(plain.decided(), codeless?.decided() ?? Infinity),
    forget: (shown: number) => codeless?.forget(shown),
    /** What was found is shown: one reading is enough where both go on alike, or at the end. */
    settle(ended: boolean) {
      if (ended || codeless?.agreesWith(plain)) codeless = undefined
    },
  }
}

// A key joined to a name can take in the start of the next key, which is found without it. So the
// text is also read without such keys, and what either reading finds is replaced.
const READINGS = [false, true]

function keyShapes(emit: EmitText, joined: boolean[]): TextStream {
  const owners = textOwners(emit)
  // What the readings find alike in one piece. It holds the text, so it is emptied after each.
  const shapesIn: ShapesInText = { found: new Map(), starts: new Map(), arriving: new Map() }
  const readings = joined.map((one) => keyReading(one, shapesIn))
  let messageId: string | undefined
  let waiting = ''
  // How much of the text was shown, and the keys found in the rest.
  let shown = 0
  let keys: FoundKey[] = []
  let lastShown = ''

  /** Says after the fact that a key was shown, and what came after it, up to the next key, once more. */
  const lateMarks = () =>
    mergeFindings(
      keys.filter(({ late, range: [, to] }) => late && to <= shown),
      [],
    )
      .map(({ kind, range: [, to] }) => {
        const next = keys.reduce(
          (first, { range: [from] }) => (from >= to ? Math.min(first, from) : first),
          shown,
        )
        const after = lastShown.slice(Math.max(0, lastShown.length - (shown - to)))

        return replaceFindings('', [{ kind, range: [0, 0] }]) + after.slice(0, next - to)
      })
      .join('')

  const show = () => {
    shapesIn.found.clear()
    shapesIn.starts.clear()
    shapesIn.arriving.clear()
    // One by one: a call takes only so many arguments.
    for (const reading of readings) for (const key of reading.take()) keys.push(key)
    let end = Math.min(...readings.map((reading) => reading.decided()))
    const cutKey = () => keys.find(({ range: [from, to] }) => from < end && end < to)

    // A key that one reading found waits for the other, so it is replaced once and whole.
    for (let key = cutKey(); key && end > shown; key = cutKey()) end = key.range[0]
    if (end <= shown) return
    const ready = mergeFindings(
      keys.filter(({ range: [, to] }) => shown < to && to <= end),
      [],
    )
    const marks = lateMarks()
    const rest = replaceFindings(
      waiting.slice(0, end - shown),
      ready.map(({ kind, range: [from, to] }) => ({
        kind,
        range: [Math.max(0, from - shown), to - shown],
      })),
    )
    const text = marks + rest

    waiting = waiting.slice(end - shown)
    if (marks || ready[0])
      owners.replace(text.length + waiting.length, marks !== '' || ready[0]!.range[0] < shown)
    owners.consume(text)
    lastShown = (lastShown + text).slice(-LAST_SHOWN_CHARS)
    shown = end
    keys = keys.filter(({ range: [, to] }) => to > end)
    for (const reading of readings) reading.forget(shown)
  }
  const boundary = () => {
    for (const reading of readings) reading.boundary()
    show()
  }

  return {
    boundary,
    flush() {
      for (const reading of readings) reading.flush()
      show()
      for (const reading of readings) reading.settle(true)
    },
    push(text: string, metadata?: PreviewTextMetadata) {
      if (!text) return
      if (metadata?.messageId !== messageId) boundary()
      messageId = metadata?.messageId
      // What was held may end here, under its own message.
      for (const reading of readings) reading.begin(text)
      show()
      owners.add(text.length, metadata)
      waiting += text
      for (const reading of readings) reading.push(text)
      show()
      for (const reading of readings) reading.settle(false)
    },
  }
}

/**
 * Replaces the known key shapes in text that arrives in pieces, before they are sent. Text with
 * terminal codes is read as it is and also without them, since a code may stand inside a key: only
 * what every reading lets through is shown. `report` hears of text that could not be checked.
 */
export const streamedKeyShapes = (
  emit: EmitText,
  report: (error: unknown) => void,
  readings = READINGS,
) => failClosed((shown) => keyShapes(shown, readings), emit, report)
