import { logError } from '@/lib/observability'

import { liveActivityDeps } from './live-activities'
import { sweepIdleLiveActivities } from './live-activity-idle'

const LIVE_ACTIVITY_SWEEP_MS = 60_000

/** Ends idle cards whose in-memory end timer was lost (restart, deploy,
 *  another replica). Returns a function that stops it. */
export function startLiveActivityIdleSweep(): () => void {
  let running = false
  const sweep = async () => {
    if (running) return
    running = true
    try {
      await sweepIdleLiveActivities(liveActivityDeps)
    } catch (error) {
      logError('push.live_activity.idle_sweep_failed', error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void sweep(), LIVE_ACTIVITY_SWEEP_MS)

  timer.unref()
  void sweep()

  return () => {
    clearInterval(timer)
  }
}
