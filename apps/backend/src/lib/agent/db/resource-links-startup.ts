import { isShuttingDown } from '@/lib/lifecycle'
import { logError, logEvent } from '@/lib/observability'

type Backfill = {
  run: () => Promise<number>
  onMoved: () => void
  exit?: (code: number) => void
  shuttingDown?: () => boolean
}

// Readiness waits for the backfill (#7217) and liveness is TCP-only, so a failed run would
// leave the replica unready forever. Exiting lets the orchestrator restart it and retry;
// the move is idempotent and committed per conversation, so a retry loses nothing.
// A replica already draining closes the database under the backfill; that failure is
// expected and must not race the shutdown's own exit.
export function startResourceLinkBackfill({
  run,
  onMoved,
  exit = (code) => process.exit(code),
  shuttingDown = isShuttingDown,
}: Backfill): Promise<void> {
  return run().then(
    (conversations) => {
      onMoved()
      if (conversations)
        logEvent('info', 'backend.migration.resource_links_moved', { conversations })
    },
    (error: unknown) => {
      logError('backend.migration.resource_links_failed', error)
      if (!shuttingDown()) exit(1)
    },
  )
}
