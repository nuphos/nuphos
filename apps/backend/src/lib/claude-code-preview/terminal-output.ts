import { CUT_MARGIN } from './runtime-snapshot-limit'

import type { EmitText } from './text-owners'

export type TerminalOutputUpdate = {
  data: string
  /** `'replace'` for string `_meta.terminal_output`; `'append'` for `{ data }` and `_meta.terminal_output_delta`. */
  mode: 'append' | 'replace'
}

// Bounded tail kept for any single live terminal output chunk; keys split across
// the cut are excluded by comparing against a wider CUT_MARGIN slice.
export const MAX_TERMINAL_OUTPUT_TAIL_CHARS = 64 * 1024
const MAX_TRACKED_TERMINALS = 128

function dataField(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const data = (value as Record<string, unknown>).data

  return typeof data === 'string' ? data : undefined
}

/** Extracts live output from `_meta.terminal_output` / `_meta.terminal_output_delta`. */
export function extractTerminalOutput(
  payload: Record<string, unknown>,
): TerminalOutputUpdate | undefined {
  const meta = payload._meta

  if (!meta || typeof meta !== 'object') return undefined
  const fields = meta as Record<string, unknown>

  let output: TerminalOutputUpdate | undefined

  if (typeof fields.terminal_output === 'string') {
    output = { data: fields.terminal_output, mode: 'replace' }
  } else {
    const objectData = dataField(fields.terminal_output)

    if (objectData !== undefined) output = { data: objectData, mode: 'append' }
  }

  const delta =
    typeof fields.terminal_output_delta === 'string'
      ? fields.terminal_output_delta
      : dataField(fields.terminal_output_delta)

  if (output && delta) return { data: output.data + delta, mode: output.mode }
  if (output && output.data.length > 0) return output
  if (delta && delta.length > 0) return { data: delta, mode: 'append' }

  return undefined
}

function commonSuffixLength(a: string, b: string, limit: number): number {
  const max = Math.min(a.length, b.length, limit)
  let kept = 0

  while (kept < max && a[a.length - 1 - kept] === b[b.length - 1 - kept]) kept += 1

  return kept
}

type StreamFilter = { push: (text: string) => void }

/**
 * Per-tool streaming redactor for live terminal output: applies cross-chunk
 * redaction across arbitrary splits and bounds oversized chunks to a safe tail.
 */
export function createTerminalOutputRedactor(createFilter: (emit: EmitText) => StreamFilter) {
  const streams = new Map<string, { push: (chunk: string) => string }>()

  const openStream = (toolCallId: string) => {
    let buffer = ''
    const filter = createFilter((piece) => {
      buffer += piece
    })
    const entry = {
      push(chunk: string): string {
        buffer = ''
        filter.push(chunk)

        return buffer
      },
    }

    streams.delete(toolCallId)
    if (streams.size >= MAX_TRACKED_TERMINALS) {
      const oldest = streams.keys().next().value

      if (oldest !== undefined) streams.delete(oldest)
    }
    streams.set(toolCallId, entry)

    return entry
  }

  const pushOversized = (toolCallId: string, data: string): string => {
    const windowSize = MAX_TERMINAL_OUTPUT_TAIL_CHARS + CUT_MARGIN
    const narrow = data.slice(-windowSize)
    const emitted = openStream(toolCallId).push(narrow)

    if (data.length <= windowSize) {
      return emitted.slice(-MAX_TERMINAL_OUTPUT_TAIL_CHARS).replace(/^[\uDC00-\uDFFF]/, '')
    }
    let widerEmitted = ''
    const widerFilter = createFilter((piece) => {
      widerEmitted += piece
    })

    widerFilter.push(data.slice(-(MAX_TERMINAL_OUTPUT_TAIL_CHARS + 2 * CUT_MARGIN)))
    const kept = commonSuffixLength(emitted, widerEmitted, MAX_TERMINAL_OUTPUT_TAIL_CHARS)

    return emitted.slice(emitted.length - kept).replace(/^[\uDC00-\uDFFF]/, '')
  }

  return {
    redact(toolCallId: string, output: TerminalOutputUpdate): TerminalOutputUpdate | undefined {
      const { data, mode } = output

      if (data.length > MAX_TERMINAL_OUTPUT_TAIL_CHARS) {
        const tail = pushOversized(toolCallId, data)

        return tail ? { data: tail, mode: 'replace' } : undefined
      }
      const stream =
        mode === 'replace'
          ? openStream(toolCallId)
          : (streams.get(toolCallId) ?? openStream(toolCallId))
      const safe = stream.push(data)

      if (!safe) return undefined
      if (safe.length > MAX_TERMINAL_OUTPUT_TAIL_CHARS) {
        return {
          data: safe.slice(-MAX_TERMINAL_OUTPUT_TAIL_CHARS).replace(/^[\uDC00-\uDFFF]/, ''),
          mode: 'replace',
        }
      }

      return { data: safe, mode }
    },
    delete(toolCallId: string) {
      streams.delete(toolCallId)
    },
    clear() {
      streams.clear()
    },
  }
}
