import { queryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryKeys } from './keys.ts'

/** The team's live voice minutes this month, and whether this server offers live voice at all. */
export const voiceUsageQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.voiceUsage(teamId),
    queryFn: () => api.voiceUsage(teamId),
  })

/** Where an administrator subscribes or changes the plan. */
export const voiceBillingPath = (teamId: string) =>
  `/teams/${encodeURIComponent(teamId)}/settings/billing`

/** The month rolls over at midnight UTC, so the date is read in UTC too. */
export function resetDate(resetsAt: string) {
  return new Date(resetsAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}
