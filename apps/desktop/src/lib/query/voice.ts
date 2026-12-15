import { queryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryKeys } from './keys.ts'

/** The team's live voice minutes this month, and whether this server offers live voice at all. */
export const voiceUsageQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.voiceUsage(teamId),
    queryFn: () => api.voiceUsage(teamId),
  })
