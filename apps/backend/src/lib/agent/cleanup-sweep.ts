import { retryArchivedHomes, retryArchivedTaskTriggers } from '@/lib/agent/archive-cleanup'
import { reclaimSessionHomes } from '@/lib/claude-code-preview/runtime-session-home'
import { logError, logEvent } from '@/lib/observability'
import { claimRun } from '@/lib/redis'
import { restoreExternalChats } from '@/lib/slack/external-chats'
import { startupStep } from '@/lib/startup-step'

const SWEEP_INTERVAL_MS = 60 * 60 * 1000
// After a start, and after a tick another replica's claim refused.
const RETRY_DELAY_MS = 60 * 1000

let timer: ReturnType<typeof setTimeout> | undefined
let stopped = false

/** The hourly sweep, on one replica: every replica ticks, the first to claim the hour
 *  retries archive cleanup and reclaims session homes. False when another replica holds
 *  the hour. */
export async function sweepOnOneReplica(): Promise<boolean> {
  if (!(await claimRun('agent:cleanup-sweep', SWEEP_INTERVAL_MS - 5 * 60 * 1000))) return false
  await retryArchivedTaskTriggers().catch((err: unknown) => {
    logError('agent.archive_trigger_cleanup.failed', err)
  })
  await retryArchivedHomes().catch((err: unknown) => {
    logError('agent.session_home_reclaim.failed', err)
  })
  await reclaimSessionHomes().catch((err: unknown) => {
    logError('agent.session_home_reclaim.failed', err)
  })

  return true
}

/** How long after a tick the next one comes. A refused claim may be one a replica
 *  that is gone took just before a deploy, so it is asked again soon: waiting the
 *  full interval leaves almost two hours between sweeps. */
export const nextSweepDelay = (swept: boolean) => (swept ? SWEEP_INTERVAL_MS : RETRY_DELAY_MS)

// One timer, set again only when a tick ends: a slow reclaim cannot overlap the next.
function schedule(delayMs: number) {
  timer = setTimeout(() => {
    void sweepOnOneReplica()
      .catch((err: unknown) => {
        logError('agent.cleanup_sweep.failed', err)

        return false
      })
      .then((swept) => {
        if (!stopped) schedule(nextSweepDelay(swept))
      })
  }, delayMs)
}

export const cleanupSweep = {
  init(): void {
    stopped = false
    // Not awaited: it scans every conversation, which a busy MongoDB makes slow.
    void startupStep('external_chats', restoreExternalChats).catch((err: unknown) => {
      logError('backend.migration.external_chats_restore_failed', err)
    })
    schedule(RETRY_DELAY_MS)
    logEvent('info', 'backend.cleanup_sweep.ready')
  },
  shutdown(): void {
    stopped = true
    if (timer) clearTimeout(timer)
  },
}
