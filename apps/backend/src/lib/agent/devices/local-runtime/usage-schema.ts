// The provider's usage body as a computer relays it, narrowed to what runtime-quota reads.
import { z } from 'zod'

import { codexCreditsSchema } from '@/lib/claude-code-preview/runtime-quota-shape'

/** One usage window as Anthropic or ChatGPT reports it. A window that does not
 *  fit becomes null rather than failing: the good windows beside it still count. */
const usageWindowSchema = z
  .object({
    utilization: z.number().optional(),
    resets_at: z.string().max(60).nullable().optional(),
    used_percent: z.number().optional(),
    limit_window_seconds: z.number().optional(),
    reset_after_seconds: z.number().optional(),
  })
  .nullable()
  .catch(null)

const subscriptionUsageSchema = z.object({
  five_hour: usageWindowSchema.optional(),
  seven_day: usageWindowSchema.optional(),
  seven_day_opus: usageWindowSchema.optional(),
  seven_day_sonnet: usageWindowSchema.optional(),
  plan_type: z.string().max(60).optional(),
  rate_limit: z
    .object({
      primary_window: usageWindowSchema.optional(),
      secondary_window: usageWindowSchema.optional(),
    })
    .nullable()
    .optional(),
  credits: codexCreditsSchema,
  // Grok's ACP billing.
  config: z
    .object({
      creditUsagePercent: z.number().optional(),
      currentPeriod: z
        .object({ type: z.string().max(60).optional(), end: z.string().max(60).optional() })
        .optional(),
    })
    .optional()
    .catch(undefined),
  // Cursor's dashboard.
  billingCycleEnd: z
    .union([z.string().max(20), z.number()])
    .optional()
    .catch(undefined),
  planUsage: z.object({ totalPercentUsed: z.number().optional() }).optional().catch(undefined),
  // CodeBuddy's billing summary.
  data: z
    .object({
      Packages: z
        .array(
          z.object({
            CycleTotalCapacity: z.union([z.string().max(40), z.number()]).optional(),
            CycleRemainCapacity: z.union([z.string().max(40), z.number()]).optional(),
            CapacityUnit: z.string().max(20).optional(),
          }),
        )
        .max(100)
        .optional(),
      SubscriptionPackageName: z.string().max(60).optional(),
    })
    .optional()
    .catch(undefined),
})

/** OpenCode Go's three windows, which DeepSeek Harness reads. */
const openCodeGoWindowSchema = z
  .object({ percent: z.number(), resetsAt: z.string().max(60).nullable().optional() })
  .optional()
  .catch(undefined)

const openCodeGoUsageSchema = z
  .object({
    rolling: openCodeGoWindowSchema,
    weekly: openCodeGoWindowSchema,
    monthly: openCodeGoWindowSchema,
  })
  .refine((usage) => Boolean(usage.rolling ?? usage.weekly ?? usage.monthly))

/** What each agent relays. Claude and Codex send their own body; Hermes sends the
 *  `windows` of `hermes usage --json`; DeepSeek Harness nests OpenCode Go's windows
 *  and Pi nests the body of the subscription it is signed in to, under `usage`. */
export const localUsageSchema = subscriptionUsageSchema.extend({
  provider: z.string().max(60).optional(),
  plan: z.string().max(60).nullable().optional(),
  windows: z
    .array(
      z.object({
        label: z.string().max(60),
        used_percent: z.number().nullable(),
        resets_at: z.string().max(60).nullable().optional(),
      }),
    )
    .max(10)
    .optional(),
  via: z.string().max(60).optional(),
  usage: z.union([openCodeGoUsageSchema, subscriptionUsageSchema]).optional(),
  // Antigravity's `agy /usage` answer.
  status: z.string().max(40).optional().catch(undefined),
  command: z
    .object({
      data: z
        .object({
          groups: z
            .array(
              z.object({
                buckets: z
                  .array(
                    z.object({
                      id: z.string().max(60).optional(),
                      remaining_fraction: z.number().optional(),
                      reset_time: z.string().max(60).nullable().optional(),
                    }),
                  )
                  .max(20),
              }),
            )
            .max(10),
        })
        .optional(),
    })
    .optional()
    .catch(undefined),
})
