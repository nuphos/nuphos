import { z } from 'zod'

import { clampPercent, unavailable } from './runtime-quota-shape'

import type { RuntimeInstance } from './runtime-instances'
import type { RuntimeQuota, RuntimeQuotaWindow } from './runtime-quota-shape'

// `agy -p /usage --output-format json` answers with the quota buckets of the
// signed-in account: Gemini and the third-party models each have a five-hour and
// a weekly bucket. A bucket id this list does not know is a group added later,
// and is skipped rather than shown without a name. A bucket with a reset time
// but no fraction is read as used up, in case protobuf JSON leaves the zero out.
const antigravityUsageSchema = z
  .object({
    status: z.string(),
    command: z
      .object({
        data: z
          .object({
            groups: z.array(
              z.object({
                buckets: z.array(
                  z.object({
                    id: z.string().optional(),
                    remaining_fraction: z.number().optional(),
                    reset_time: z.string().nullable().optional(),
                  }),
                ),
              }),
            ),
          })
          .optional(),
      })
      .optional(),
  })
  .passthrough()

const ANTIGRAVITY_BUCKETS: Record<string, Pick<RuntimeQuotaWindow, 'label' | 'hours' | 'scope'>> = {
  'gemini-5h': { label: 'Gemini · 5-hour', hours: 5, scope: 'Gemini' },
  'gemini-weekly': { label: 'Gemini · Weekly', hours: 168, scope: 'Gemini' },
  'gemini-argon-wtu-weekly': { label: 'Gemini Argon · Weekly', hours: 168, scope: 'Gemini Argon' },
  '3p-5h': { label: 'Claude & GPT · 5-hour', hours: 5, scope: 'Claude & GPT' },
  '3p-weekly': { label: 'Claude & GPT · Weekly', hours: 168, scope: 'Claude & GPT' },
}

export function normalizeAntigravityUsage(
  instance: RuntimeInstance,
  body: unknown,
  fetchedAt: string,
): RuntimeQuota {
  const parsed = antigravityUsageSchema.safeParse(body)

  if (!parsed.success || parsed.data.status !== 'SUCCESS')
    return unavailable(instance, fetchedAt, 'Unrecognized usage response')
  const windows = (parsed.data.command?.data?.groups ?? [])
    .flatMap((group) => group.buckets)
    .flatMap((bucket) => {
      const naming = ANTIGRAVITY_BUCKETS[bucket.id ?? '']

      if (!bucket.id || !naming) return []
      const remaining = bucket.remaining_fraction ?? (bucket.reset_time ? 0 : undefined)

      if (remaining === undefined) return []

      return [
        {
          id: bucket.id,
          ...naming,
          usedPercent: clampPercent((1 - remaining) * 100),
          resetsAt: bucket.reset_time ?? null,
        },
      ]
    })

  return {
    runtimeId: instance.id,
    provider: instance.provider,
    fetchedAt,
    available: windows.length > 0,
    ...(windows.length ? {} : { reason: 'No usage windows reported' }),
    windows,
  }
}
