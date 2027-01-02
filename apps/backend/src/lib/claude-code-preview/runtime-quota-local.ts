import { z } from 'zod'

import { clampPercent, unavailable } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota } from './runtime-quota-shape'

// Cursor's dashboard `GetCurrentPeriodUsage` is Connect JSON: a percent the
// plan has used, and the billing cycle's end as epoch milliseconds in a string.
// An allowance used 0% sends no field at all, so a plan with nothing used still
// reads as 0.
const cursorUsageSchema = z
  .object({
    billingCycleEnd: z.union([z.string(), z.number()]).optional(),
    planUsage: z.object({ totalPercentUsed: z.number().default(0) }).passthrough(),
  })
  .passthrough()

export function normalizeCursorUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = cursorUsageSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const end = new Date(Number(parsed.data.billingCycleEnd))

  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: true,
    windows: [
      {
        id: 'period',
        label: 'Billing cycle',
        hours: 720,
        usedPercent: clampPercent(parsed.data.planUsage.totalPercentUsed),
        // A timestamp out of Date's range must read as no reset, never throw.
        resetsAt: end.getTime() > 0 ? end.toISOString() : null,
      },
    ],
  }
}

// CodeBuddy's `get-user-resource-summary` lists the account's credit packages,
// each with this cycle's total and what remains, as decimal strings. It names
// no reset time: that sits in package listings that need CodeBuddy's own
// package codes, so the window has none.
// A missing, null or unreadable amount fails the parse: it must never pass for 0.
const credits = z.union([z.string().trim().min(1), z.number()]).pipe(z.coerce.number().finite())
const codebuddyUsageSchema = z
  .object({
    data: z.object({
      Packages: z
        .array(
          z
            .object({
              CycleTotalCapacity: credits,
              CycleRemainCapacity: credits,
              CapacityUnit: z.string().optional(),
            })
            .passthrough(),
        )
        .default([]),
      SubscriptionPackageName: z.string().optional(),
    }),
  })
  .passthrough()

export function normalizeCodebuddyUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = codebuddyUsageSchema.safeParse(body)

  if (!parsed.success) return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const packages = parsed.data.data.Packages.filter(
    (p) => (p.CapacityUnit ?? 'credits') === 'credits',
  )
  const total = packages.reduce((sum, p) => sum + p.CycleTotalCapacity, 0)
  const remaining = packages.reduce((sum, p) => sum + p.CycleRemainCapacity, 0)
  const { SubscriptionPackageName: plan } = parsed.data.data

  // More left than granted is rollover and reads 0% used; less than nothing is not a reading.
  if (total <= 0 || remaining < 0)
    return unavailable(instance, fetchedAt, 'No usage windows reported')

  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: true,
    ...(plan ? { plan } : {}),
    windows: [
      {
        id: 'period',
        label: 'Credits',
        usedPercent: clampPercent(((total - remaining) / total) * 100),
        resetsAt: null,
      },
    ],
  }
}

/** What a computer reads from its own sign-in. The hosted probe knows none of
 *  these and would ask for them as Claude, so a hosted agent never reports them.
 *  Antigravity is read the same way, from the computer's own sign-in. */
export const LOCAL_NORMALIZE = {
  cursor: normalizeCursorUsage,
  codebuddy: normalizeCodebuddyUsage,
} as const

/** Providers whose usage is read on the device; the hosted probe would read Claude's files instead. */
const DEVICE_ONLY = new Set(['antigravity', 'hermes', 'dsh', 'pi', 'minimax', 'copilot', 'omp'])

export const isHostedLocalOnly = (instance: RuntimeInstance) =>
  (instance.kind !== 'local' && instance.provider in LOCAL_NORMALIZE) ||
  (DEVICE_ONLY.has(instance.provider) && !instance.local)
