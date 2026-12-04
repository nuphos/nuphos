import { z } from 'zod'

import { clampPercent, unavailable } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota-shape'

// Hermes Agent (`hermes usage --json`) and DeepSeek Harness on an OpenCode Go key
// report the same thing: usage windows with a percent used and a reset time.
const windowsSchema = z
  .object({
    plan: z.string().nullable().optional(),
    windows: z.array(
      z.object({
        label: z.string(),
        used_percent: z.number(),
        resets_at: z.string().nullable().optional(),
      }),
    ),
  })
  .passthrough()

export function normalizeWindowsUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = windowsSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const windows = parsed.data.windows.map((window, i) => ({
    id: `window-${i}`,
    label: window.label,
    usedPercent: clampPercent(window.used_percent),
    resetsAt: window.resets_at ?? null,
  }))

  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: windows.length > 0,
    ...(windows.length ? {} : { reason: 'No usage windows reported' }),
    ...(parsed.data.plan ? { plan: parsed.data.plan } : {}),
    windows,
  }
}
