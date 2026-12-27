// Cua Driver posts input to an app in the background unless a call asks otherwise. Foreground
// delivery activates the window and may move the person's pointer.
import type { ToolResult } from '@/lib/mcp/protocol'

/** Tools that always take the screen, or whose script or recording may do so unseen. */
const UNREADABLE = new Set(['bring_to_front', 'run_script', 'replay_trajectory'])

/** The driver reads these values in any case, and takes `"true"` for `true`. */
const word = (value: unknown) => String(value).trim().toLowerCase()

/** Whether any object in the call, a `run_steps` step included, has an entry that matches. */
function some(value: unknown, matches: (key: string, value: unknown) => boolean): boolean {
  if (typeof value !== 'object' || value === null) return false

  return Object.entries(value).some(([key, child]) => matches(key, child) || some(child, matches))
}

// `dispatch` is the driver's older name for `delivery_mode`.
const asksForeground = (key: string, value: unknown) =>
  (key === 'delivery_mode' || key === 'dispatch') && word(value) === 'foreground'

export function mayTakeForeground(args: Record<string, unknown>): boolean {
  return some(
    args,
    (key, value) =>
      asksForeground(key, value) ||
      (key === 'foreground_fallback' && word(value) === 'true') ||
      // `scope: "desktop"`, or `target: { kind: "desktop" }`.
      ((key === 'scope' || key === 'capture_scope' || key === 'kind') &&
        word(value) === 'desktop') ||
      // A tool is named by `tool`, or by the key of a step.
      UNREADABLE.has(key) ||
      (key === 'tool' && UNREADABLE.has(word(value))),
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
  return some(args, asksForeground) ? 'foreground' : undefined
}
