import type { EmitText } from './text-owners'

export type TerminalOutputUpdate = {
  data: string
  /** `'replace'` for string `_meta.terminal_output`; `'append'` for `{ data }` and `_meta.terminal_output_delta`. */
  mode: 'append' | 'replace'
}

export const MAX_TERMINAL_OUTPUT_TAIL_CHARS = 64 * 1024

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

type StreamFilter = { push: (text: string) => void }

/**
 * Per-tool streaming redactor for live terminal output: applies cross-chunk
 * redaction across arbitrary splits, bounds emitted chunks to a safe tail,
 * and ignores late output once a tool call has finished.
 */
export function createTerminalOutputRedactor(createFilter: (emit: EmitText) => StreamFilter) {
  const streams = new Map<string, { push: (chunk: string) => string }>()
  const finished = new Set<string>()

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

    streams.set(toolCallId, entry)

    return entry
  }

  return {
    redact(toolCallId: string, output: TerminalOutputUpdate): TerminalOutputUpdate | undefined {
      if (finished.has(toolCallId)) return undefined
      const { data, mode } = output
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
    finish(toolCallId: string) {
      streams.delete(toolCallId)
      finished.add(toolCallId)
    },
  }
}

export type TerminalOutputRedactor = ReturnType<typeof createTerminalOutputRedactor>
