import { config } from '@/config'
import { logEvent } from '@/lib/observability'

import { mintDashboardPanelToken } from '../panel-principal'

import { PanelExecError } from './errors'
import { runOnRuntime } from './runtime-run'
import { selectPanelRuntime } from './runtime-select'

const RETRY_BACKOFF_MS = 2_000
const EXEC_LEASE_GRACE_MS = 60_000
const PANEL_TOKEN_TTL_SECONDS = Math.ceil(
  (config.dashboards.execTimeoutMs + EXEC_LEASE_GRACE_MS) / 1_000,
)

/** A panel runs as its script's author, so it stops when the author can no longer
 *  run scripts here; the message says why and who can take it over. */
export function authorUnavailable(stillMember: boolean): PanelExecError {
  const why = stillMember
    ? 'is now a Viewer in this team (a panel’s author must be an Administrator or Editor)'
    : 'is no longer a member of this team'

  return new PanelExecError(
    'author_unavailable',
    `This panel runs with its author’s access, and its author ${why}. An Administrator or Editor can take it over by editing and saving its script, or remove the panel.`,
  )
}

/** Run a script as `userId` on one of their runtimes with a token minted for
 *  `scriptId`, retrying once on a transient runtime failure. `claim` runs before
 *  each attempt; when it answers false the run is abandoned and this returns null.
 *  Used by Board runners. */
export async function runScript<T>(job: {
  teamId: string
  scriptId: string
  userId: string
  code: string
  params: Record<string, unknown>
  jobId: string
  parse: (stdout: string) => T
  claim?: () => Promise<boolean>
}): Promise<{ output: T; durationMs: number; runtimeId?: string } | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      const runtime = await selectPanelRuntime({
        teamId: job.teamId,
        panelId: job.scriptId,
        userId: job.userId,
      })

      if (job.claim && !(await job.claim())) return null
      const nuphosToken = mintDashboardPanelToken({
        userId: job.userId,
        teamId: job.teamId,
        panelId: job.scriptId,
        ttlSec: PANEL_TOKEN_TTL_SECONDS,
      })
      const { output, durationMs } = await runOnRuntime({
        runtime,
        jobId: `${job.jobId}-${String(attempt)}`,
        nuphosToken,
        code: job.code,
        params: job.params,
        parse: job.parse,
      })

      return { output, durationMs, runtimeId: runtime.endpoint.runtimeId }
    } catch (err) {
      if (!(err instanceof PanelExecError && err.retryable) || attempt >= 1) throw err
      logEvent('warn', 'dashboard.panel.exec_retry', { job_id: job.jobId, reason: err.message })
      await Bun.sleep(RETRY_BACKOFF_MS)
    }
  }
}
