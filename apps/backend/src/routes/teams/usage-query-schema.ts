import { z } from 'zod'

import { isTimeZone } from '@/lib/agent/agent-stats'
import { USAGE_BUCKETS, USAGE_DIMENSIONS } from '@/lib/agent/usage-query'

// `a,b` lists: the dimensions to group by, and each dimension's allowed values.
const csv = z
  .string()
  .max(4000)
  .transform((value) => value.split(',').filter(Boolean))

export const usageQuerySchema = z
  .object({
    from: z.coerce.date(),
    to: z.coerce.date(),
    bucket: z.enum(USAGE_BUCKETS).optional(),
    timeZone: z.string().max(64).refine(isTimeZone, 'Unknown time zone').optional(),
    groupBy: csv.pipe(z.array(z.enum(USAGE_DIMENSIONS)).max(3)).default(''),
    ...Object.fromEntries(USAGE_DIMENSIONS.map((dimension) => [dimension, csv.optional()])),
  })
  .refine(({ from, to }) => from < to && to.getTime() - from.getTime() <= 400 * 86_400_000, {
    message: 'The range must run forward and span at most 400 days',
  })
