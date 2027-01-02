import { z } from 'zod'

import { clampPercent, unavailable } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota, RuntimeQuotaWindow } from './runtime-quota-shape'

function quotaOf(
  instance: RuntimeInstance,
  fetchedAt: string,
  windows: RuntimeQuotaWindow[],
  plan?: string | null,
): RuntimeQuota {
  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: windows.length > 0,
    ...(windows.length ? {} : { reason: 'No usage windows reported' }),
    ...(plan ? { plan } : {}),
    windows,
  }
}

// `hermes usage --json` (documented, keys stable): one document for the provider
// Hermes is set to use, with each window's percent used (0-100) and reset time.
const hermesSchema = z
  .object({
    provider: z.string().optional(),
    plan: z.string().nullable().optional(),
    windows: z.array(
      z.object({
        label: z.string(),
        used_percent: z.number().nullable(),
        resets_at: z.string().nullable().optional(),
      }),
    ),
  })
  .passthrough()

const slug = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')

// Hermes names a window only in words, so what it is gets read from them here, once.
// The words are Hermes's own, per provider: Codex, Anthropic, OpenCode Go and Nous.
const HERMES_WINDOWS: Record<string, Pick<RuntimeQuotaWindow, 'hours' | 'scope'> | undefined> = {
  Session: { hours: 5 },
  Weekly: { hours: 168 },
  Monthly: { hours: 720 },
  'Current session': { hours: 5 },
  'Current week': { hours: 168 },
  'Opus week': { hours: 168, scope: 'Opus' },
  'Sonnet week': { hours: 168, scope: 'Sonnet' },
  Today: { hours: 24 },
  'This week': { hours: 168 },
  'This month': { hours: 720 },
  'Large models (monthly)': { hours: 720 },
}

export function normalizeHermesUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = hermesSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  // The provider is part of the id: the history keeps one series per id, and a
  // different provider's "Weekly" is not the same series.
  const windows = parsed.data.windows.flatMap((window) =>
    window.used_percent === null
      ? []
      : {
          id: slug(`${parsed.data.provider ?? ''} ${window.label}`),
          label: window.label,
          ...HERMES_WINDOWS[window.label],
          usedPercent: clampPercent(window.used_percent),
          resetsAt: window.resets_at ?? null,
        },
  )

  return quotaOf(instance, fetchedAt, windows, parsed.data.plan)
}

// OpenCode Go's `/zen/go/v1/usage`, which DeepSeek Harness uses with an OpenCode Go
// key: floored percent used (0-100) and an ISO reset for each of three windows.
const openCodeGoWindow = z
  .object({ percent: z.number(), resetsAt: z.string().nullable().optional() })
  .optional()
const openCodeGoSchema = z.object({
  usage: z.object({
    rolling: openCodeGoWindow,
    weekly: openCodeGoWindow,
    monthly: openCodeGoWindow,
  }),
})

export function normalizeOpenCodeGoUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = openCodeGoSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const windows: RuntimeQuotaWindow[] = []

  for (const [id, label, hours] of [
    // The rolling window's width is not reported.
    ['rolling', 'Rolling window', undefined],
    ['weekly', 'Weekly', 168],
    ['monthly', 'Monthly', 720],
  ] as const) {
    const window = parsed.data.usage[id]

    if (window)
      windows.push({
        id,
        label,
        hours,
        usedPercent: clampPercent(window.percent),
        resetsAt: window.resetsAt ?? null,
      })
  }

  return quotaOf(instance, fetchedAt, windows)
}
