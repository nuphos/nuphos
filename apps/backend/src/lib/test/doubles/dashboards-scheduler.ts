import { mock } from 'bun:test'

import * as actual from '@/lib/dashboards/exec/scheduler'

import { buildDouble, makeInstaller } from '../double-registry'

/**
 * The real exports, snapshotted before the registration below. A suite that
 * wants to record *and* delegate must call through this — reading them back off
 * the module would land on the stand-in and recurse.
 */
export const real = { ...actual }

const double = buildDouble('@/lib/dashboards/exec/scheduler', actual)

await mock.module('@/lib/dashboards/exec/scheduler', () => double)

export const useDashboardScheduler = makeInstaller<typeof actual>('@/lib/dashboards/exec/scheduler')
