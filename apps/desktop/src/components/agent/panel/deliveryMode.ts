import type { ToolPart } from './parts'

/** Whether a Computer Use call stayed in the background or took over the person's screen. */
export function getDeliveryMode(part: ToolPart): 'background' | 'foreground' | null {
  if (!Array.isArray(part.output)) return null
  const items = part.output as ({ type?: unknown; mode?: unknown } | null)[]
  const mode = items.find((item) => item?.type === 'delivery')?.mode

  return mode === 'background' || mode === 'foreground' ? mode : null
}
