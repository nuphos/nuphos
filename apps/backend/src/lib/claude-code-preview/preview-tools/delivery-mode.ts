// Cua Driver posts input to an app in the background unless the call asks for foreground
// delivery, which activates the window and may move the person's pointer.
import type { ToolResult } from '@/lib/mcp/protocol'

/** `delivery_mode: 'foreground'` anywhere in the call: an argument, a step or a script. */
const REQUESTED = /delivery_mode\W+foreground/
/** `run_steps` may also retry a refused step in the foreground on its own. */
const FALLBACK = /foreground_fallback\W+true/

export function mayTakeForeground(args: Record<string, unknown>): boolean {
  const call = JSON.stringify(args)

  return REQUESTED.test(call) || FALLBACK.test(call)
}

type Structured = {
  delivery?: { mode?: unknown }
  steps?: { ok?: boolean; delivery_fallback?: unknown }[]
}

/** How the call's input reached the app, when the call or its result says so. */
export function deliveryOf(
  args: Record<string, unknown>,
  result: ToolResult,
): 'background' | 'foreground' | undefined {
  const { delivery, steps } = (result.structuredContent ?? {}) as Structured

  if (delivery?.mode === 'background' || delivery?.mode === 'foreground') return delivery.mode
  if (steps?.some((step) => step.delivery_fallback === 'foreground')) return 'foreground'

  // A batch does not report the mode of each step, so a request that ran stands for it.
  const ran = !result.isError || steps?.some((step) => step.ok)

  return ran && REQUESTED.test(JSON.stringify(args)) ? 'foreground' : undefined
}
