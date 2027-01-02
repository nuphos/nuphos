import { config } from '@/config'
import { runDueBoardRunners } from '@/lib/agent/board-runners'
import { logError } from '@/lib/observability'

let sweepTimer: ReturnType<typeof setInterval> | undefined
let sweeping = false

function sweep(): void {
  if (sweeping) return
  sweeping = true
  void runDueBoardRunners()
    .catch((err: unknown) => {
      logError('dashboard.scheduled_refresh.sweep_failed', err)
    })
    .finally(() => {
      sweeping = false
    })
}

export const dashboardRefreshScheduler = {
  init(): void {
    sweepTimer = setInterval(sweep, config.dashboards.scheduleSweepMs)
  },
  shutdown(): void {
    if (sweepTimer) clearInterval(sweepTimer)
  },
}
