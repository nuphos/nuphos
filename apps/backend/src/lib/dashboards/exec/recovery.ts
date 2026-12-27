import { logError } from '@/lib/observability'
import { startupStep } from '@/lib/startup-step'
import { dashboardPanelSnapshots } from '@/models'

import { queueSnapshot } from './scheduler'

export async function recoverDashboardPanelExecutions(): Promise<void> {
  // The hint keeps this off finished snapshots: the planner will not pick that partial
  // index for a filter on `status` alone.
  for await (const snapshot of dashboardPanelSnapshots()
    .find({ status: 'running' }, { projection: { _id: 1 } })
    .hint('cost_panel_snapshots_running_unique')) {
    queueSnapshot(snapshot._id)
  }
}

/** Runs beside the listening server: a run holding a lease, here or on another replica, is left to it. */
export function startDashboardPanelRecovery(): void {
  void startupStep('dashboard_panel_recovery', recoverDashboardPanelExecutions).catch(
    (err: unknown) => {
      logError('dashboard.panel.recovery_failed', err)
      setTimeout(startDashboardPanelRecovery, 5_000).unref()
    },
  )
}
