import { z } from 'zod'

import { nextCronRun } from '@/lib/cron'

import type { DashboardRefreshCadence } from '@/models'

const CADENCE_CRON: Record<DashboardRefreshCadence, string> = {
  daily: '0 0 * * *',
  weekly: '0 0 * * 1',
  monthly: '0 0 1 * *',
}

/** Most frequent first. */
export const DASHBOARD_REFRESH_CADENCES: DashboardRefreshCadence[] = ['daily', 'weekly', 'monthly']

export function nextScheduledRefresh(cadence: DashboardRefreshCadence, after: Date): Date {
  return nextCronRun(CADENCE_CRON[cadence], after)
}

export const cadenceSchema = z.enum(['daily', 'weekly', 'monthly'])
