// Cua Driver posts input to an app in the background unless a call asks otherwise. Foreground
// delivery activates the window and may move the person's pointer.
import type { ToolResult } from '@/lib/mcp/protocol'

/** Whether any object in the call, a `run_steps` step included, asks for foreground delivery. */
function asksForeground(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false

  return Object.entries(value).some(
    ([key, child]) =>
      // `dispatch` is the driver's older name for `delivery_mode`; it reads either in any case.
      ((key === 'delivery_mode' || key === 'dispatch') &&
        String(child).trim().toLowerCase() === 'foreground') ||
      asksForeground(child),
  )
}

type Structured = {
  delivery?: { mode?: unknown }
  steps?: { delivery_fallback?: unknown }[]
}

/** How the input of a call that succeeded reached the app, when the call or its result says so. */
export function deliveryOf(
  args: Record<string, unknown>,
  result: ToolResult,
): 'background' | 'foreground' | undefined {
  const { delivery, steps } = (result.structuredContent ?? {}) as Structured

  if (delivery?.mode === 'background' || delivery?.mode === 'foreground') return delivery.mode
  if (steps?.some((step) => step.delivery_fallback === 'foreground')) return 'foreground'

  // A batch does not report the mode of each step, so its request stands for it.
  return asksForeground(args) ? 'foreground' : undefined
}
