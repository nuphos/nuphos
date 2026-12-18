import { randomUUID } from 'node:crypto'

import { config } from '@/config'
import { getTeamMembership } from '@/lib/identity'
import { logError, logEvent } from '@/lib/observability'
import { nuphosDashboards, dashboardPanels, dashboardPanelSnapshots } from '@/models'

import { evaluatePanelAlert } from '../alert-service'
import { mintDashboardPanelToken } from '../panel-principal'

import { PanelExecError } from './errors'
import { panelExecutionPrincipal } from './params'
import { parseOutput, runOnRuntime } from './runtime-run'
import { selectPanelRuntime } from './runtime-select'

import type { DashboardPanel, DashboardPanelSnapshot } from '@/models'
import type { ObjectId } from 'mongodb'

const RETRY_BACKOFF_MS = 2_000
const EXEC_LEASE_GRACE_MS = 60_000
const PANEL_TOKEN_TTL_SECONDS = Math.ceil(
  (config.dashboards.execTimeoutMs + EXEC_LEASE_GRACE_MS) / 1_000,
)

export function queueSnapshot(snapshotId: ObjectId): void {
  void scheduleSnapshot(snapshotId).catch((err: unknown) => {
    logError('dashboard.panel.exec_schedule_failed', err, { snapshot_id: snapshotId.toHexString() })
    const retry = setTimeout(() => {
      queueSnapshot(snapshotId)
    }, 5_000)

    retry.unref()
  })
}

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

type Run = {
  snapshot: DashboardPanelSnapshot
  panel: DashboardPanel
  userId: string
  code: string
  /** Held once the first attempt starts; fences a recovered retry from a stale worker. */
  leaseId?: string
}

export async function scheduleSnapshot(snapshotId: ObjectId): Promise<void> {
  const snapshot = await dashboardPanelSnapshots().findOne({ _id: snapshotId, status: 'running' })

  if (!snapshot) return
  if (snapshot.leaseUntil && snapshot.leaseUntil.getTime() > Date.now()) {
    requeueAfterLease(snapshot._id, snapshot.leaseUntil)

    return
  }
  const [dashboard, panel] = await Promise.all([
    nuphosDashboards().findOne({ _id: snapshot.dashboardId, teamId: snapshot.teamId }),
    dashboardPanels().findOne({ _id: snapshot.panelId, teamId: snapshot.teamId }),
  ])

  if (!dashboard || !panel) {
    await failSnapshot(
      { snapshot },
      new PanelExecError('internal', 'This panel or its dashboard was deleted.'),
    )

    return
  }
  const version = panel.versions.find((candidate) => candidate.version === snapshot.scriptVersion)

  if (!version || version.codeHash !== snapshot.codeHash) {
    await failSnapshot(
      { snapshot },
      new PanelExecError(
        'internal',
        'This panel’s script changed while it was queued. Refresh to run the current version.',
      ),
    )

    return
  }
  const userId = panelExecutionPrincipal(panel, version.authoredBy)
  const membership = await getTeamMembership(userId, snapshot.teamId.toHexString())
  const canExecute = membership?.role === 'ADMINISTRATOR' || membership?.role === 'EDITOR'

  if (!canExecute) {
    await failSnapshot({ snapshot }, authorUnavailable(Boolean(membership)))

    return
  }
  const run: Run = { snapshot, panel, userId, code: version.code }

  try {
    await executeWithRetry(run)
  } catch (err) {
    await failSnapshot(run, err)
  }
}

async function executeWithRetry(run: Run): Promise<void> {
  const result = await runScript({
    teamId: run.snapshot.teamId.toHexString(),
    scriptId: run.panel._id.toHexString(),
    userId: run.userId,
    code: run.code,
    params: run.snapshot.params,
    jobId: `panel-${run.snapshot._id.toHexString()}`,
    parse: (stdout) => parseOutput(stdout, run.panel),
    claim: () => holdLease(run),
  })

  if (result) await completeSnapshot(run, result)
}

/** Run a script as `userId` on one of their runtimes with a token minted for
 *  `scriptId`, retrying once on a transient runtime failure. `claim` runs before
 *  each attempt; when it answers false the run is abandoned and this returns null.
 *  Shared by Dashboard panels and Board runners. */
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

/** Claim (or renew) the snapshot lease for one attempt. False when another
 * worker holds it; that worker's lease expiry requeues the snapshot. */
async function holdLease(run: Run): Promise<boolean> {
  const now = new Date()
  const leaseUntil = new Date(now.getTime() + config.dashboards.execTimeoutMs + EXEC_LEASE_GRACE_MS)
  const { snapshot } = run

  if (run.leaseId) {
    const renewed = await dashboardPanelSnapshots().updateOne(
      { _id: snapshot._id, teamId: snapshot.teamId, status: 'running', leaseId: run.leaseId },
      { $set: { leaseUntil } },
    )

    return renewed.modifiedCount === 1
  }
  const leaseId = randomUUID()
  const claimed = await dashboardPanelSnapshots().findOneAndUpdate(
    {
      _id: snapshot._id,
      teamId: snapshot.teamId,
      status: 'running',
      $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
    },
    { $set: { executedAt: now, leaseId, leaseUntil } },
    { returnDocument: 'after' },
  )

  if (claimed) {
    run.leaseId = leaseId
    run.snapshot = claimed

    return true
  }
  const leased = await dashboardPanelSnapshots().findOne(
    { _id: snapshot._id, teamId: snapshot.teamId, status: 'running' },
    { projection: { leaseUntil: 1 } },
  )

  if (leased?.leaseUntil) requeueAfterLease(snapshot._id, leased.leaseUntil)

  return false
}

function requeueAfterLease(snapshotId: ObjectId, leaseUntil: Date): void {
  const timer = setTimeout(
    () => {
      queueSnapshot(snapshotId)
    },
    Math.max(0, leaseUntil.getTime() - Date.now() + 100),
  )

  timer.unref()
}

/** Persist the output, then fire post-complete hooks. */
async function completeSnapshot(
  run: Run,
  result: { output: DashboardPanelSnapshot['output']; durationMs: number; runtimeId?: string },
): Promise<void> {
  const { snapshot, panel } = run
  const teamId = snapshot.teamId
  const executedAt = snapshot.executedAt ?? new Date()
  const finishedAt = new Date()
  const fields = {
    status: 'complete' as const,
    output: result.output,
    durationMs: result.durationMs,
    executedAt,
    finishedAt,
    ...(result.runtimeId ? { runtimeId: result.runtimeId } : {}),
  }
  const persisted = await dashboardPanelSnapshots().findOneAndUpdate(
    { _id: snapshot._id, teamId, status: 'running', leaseId: run.leaseId },
    { $set: fields, $unset: { leaseId: '', leaseUntil: '' } },
    { returnDocument: 'after' },
  )

  if (!persisted) return

  await evaluatePanelAlert({ teamId, panel, snapshot: persisted }).catch((err: unknown) => {
    logError('dashboard.panel.alert_eval_failed', err, { panel_id: panel._id.toHexString() })
  })
}

/** Unknown failures stay generic: runtime stderr is never read because panel
 * code controls it and it may carry credentials. PanelExecError messages are
 * backend-authored, bounded diagnostics safe for the desktop error log. */
async function failSnapshot(run: Pick<Run, 'snapshot' | 'leaseId'>, err: unknown): Promise<void> {
  const { snapshot } = run
  const kind = err instanceof PanelExecError ? err.kind : 'internal'

  logError('dashboard.panel.exec_failed', err, {
    panel_id: snapshot.panelId.toHexString(),
    snapshot_id: snapshot._id.toHexString(),
    kind,
  })
  const now = new Date()
  const fence = run.leaseId
    ? { leaseId: run.leaseId }
    : { $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] }

  await dashboardPanelSnapshots().updateOne(
    { _id: snapshot._id, teamId: snapshot.teamId, status: 'running', ...fence },
    {
      $set: {
        status: 'failed',
        error: {
          message: err instanceof PanelExecError ? err.message : 'Panel execution failed',
          kind,
        },
        finishedAt: now,
        ...(snapshot.executedAt ? { executedAt: snapshot.executedAt } : {}),
      },
      $unset: { leaseId: '', leaseUntil: '' },
    },
  )
}

export async function recoverDashboardPanelExecutions(): Promise<void> {
  for await (const snapshot of dashboardPanelSnapshots().find(
    { status: 'running' },
    { projection: { _id: 1 } },
  )) {
    queueSnapshot(snapshot._id)
  }
}
