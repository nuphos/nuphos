import type { Part, ToolPart } from './parts'

export const MAX_LIVE_TOOL_OUTPUT_CHARS = 100_000

export function nextLiveToolOutput(current: string, delta: string, replace = false): string {
  const combined = replace ? delta : current + delta

  return combined.length <= MAX_LIVE_TOOL_OUTPUT_CHARS
    ? combined
    : combined.slice(-MAX_LIVE_TOOL_OUTPUT_CHARS)
}

export function applyToolOutputDelta(parts: Part[], event: Record<string, unknown>): Part[] {
  const toolCallId = event.toolCallId as string
  const toolName = typeof event.toolName === 'string' ? event.toolName : 'bash'
  const stream = event.stream === 'stderr' ? 'stderr' : event.stream === 'stdout' ? 'stdout' : null
  const delta = typeof event.delta === 'string' ? event.delta : ''
  const replace = event.replace === true

  if (!toolCallId || !stream || !delta) return parts
  const update = (part: ToolPart): ToolPart => ({
    ...part,
    liveOutput: {
      stdout:
        stream === 'stdout'
          ? nextLiveToolOutput(part.liveOutput?.stdout ?? '', delta, replace)
          : (part.liveOutput?.stdout ?? ''),
      stderr:
        stream === 'stderr'
          ? nextLiveToolOutput(part.liveOutput?.stderr ?? '', delta, replace)
          : (part.liveOutput?.stderr ?? ''),
    },
  })

  if (!parts.some((part) => part.type === 'tool' && part.toolCallId === toolCallId)) {
    return [
      ...parts,
      update({
        type: 'tool',
        toolCallId,
        toolName,
        state: 'input-available',
        startedAt: Date.now(),
      }),
    ]
  }

  return parts.map((part) =>
    part.type === 'tool' && part.toolCallId === toolCallId ? update(part) : part,
  )
}
