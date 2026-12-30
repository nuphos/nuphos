import type { TeamBoardItem, TeamBoardRunner } from '../../../api/team-board-types'
import type { DashboardPanelOutput } from '../../../dashboards/schema'
import type { PanelCardBody } from './homePanelState'

/** What the latest read of a pinned runner's Board returned. */
export type RunnerRead =
  | {
      status: 'ok'
      boardTitle: string
      runner: TeamBoardRunner | null
      item: TeamBoardItem | null
    }
  /** The Board itself was deleted. */
  | { status: 'not_found' }
  | { status: 'error' }

/**
 * The output a runner's item holds, when a panel can draw it. A runner may emit
 * any JSON, for a Board page of its own, so the shape is checked first.
 */
export function runnerOutput(
  data: Record<string, unknown> | undefined,
): DashboardPanelOutput | null {
  const output = data?.output as Record<string, unknown> | null | undefined

  if (!output || typeof output.title !== 'string') return null
  const drawable =
    (output.kind === 'scalar' && typeof output.value === 'number') ||
    (output.kind === 'table' && Array.isArray(output.columns) && Array.isArray(output.rows)) ||
    (output.kind === 'chart' && Array.isArray(output.series) && Array.isArray(output.data))

  return drawable ? (output as DashboardPanelOutput) : null
}

export function runnerCardBody(read: RunnerRead | null): PanelCardBody {
  if (!read) return { kind: 'loading' }
  if (read.status === 'error') return { kind: 'unreachable' }
  if (read.status === 'not_found' || !read.runner) return { kind: 'gone' }
  const data = read.item?.data
  const output = runnerOutput(data)

  if (output) return { kind: 'output', output }
  if (read.runner.running) return { kind: 'empty', reason: 'running' }
  if (data?.error) return { kind: 'empty', reason: 'failed' }

  return { kind: 'empty', reason: data?.ranAt ? 'no_output' : 'never_run' }
}
