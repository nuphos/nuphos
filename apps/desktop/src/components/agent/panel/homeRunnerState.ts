import type { TeamBoardItem, TeamBoardRunner } from '../../../api/team-board-types'
import type { DashboardPanelOutput } from '../../../dashboards/schema'
import type { PanelCardBody } from './homePanelState'

/** What the latest read of a pinned runner's Board returned. */
export type RunnerRead =
  | {
      status: 'ok'
      boardTitle: string
      runner: TeamBoardRunner | null
      /** The runner's place on its Board, from 1, as the picker numbers it. */
      number: number
      item: TeamBoardItem | null
    }
  /** The Board itself was deleted. */
  | { status: 'not_found' }
  | { status: 'error' }

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isOptional = (value: unknown, type: 'string' | 'number') =>
  value === undefined || typeof value === type

/** A column or a chart series. */
const isKeyed = (value: unknown) =>
  isFields(value) && typeof value.key === 'string' && isOptional(value.label, 'string')

/** A table or chart row: nothing in it that React or `String()` could throw on. */
const isRow = (value: unknown) =>
  isFields(value) && Object.values(value).every((cell) => cell === null || typeof cell !== 'object')

const every = (value: unknown, check: (entry: unknown) => boolean) =>
  Array.isArray(value) && value.every(check)

/**
 * The output a runner's item holds, when a panel can draw it. A runner may emit
 * any JSON, for a Board page of its own, and nothing on the server checks it, so
 * everything the card reads is checked here.
 */
export function runnerOutput(data: Fields | undefined): DashboardPanelOutput | null {
  const output = data?.output

  if (!isFields(output) || typeof output.title !== 'string') return null
  const drawable =
    (output.kind === 'scalar' &&
      typeof output.value === 'number' &&
      isOptional(output.deltaPct, 'number') &&
      isOptional(output.sublabel, 'string')) ||
    (output.kind === 'table' && every(output.columns, isKeyed) && every(output.rows, isRow)) ||
    (output.kind === 'chart' &&
      isOptional(output.description, 'string') &&
      every(output.series, isKeyed) &&
      every(output.data, isRow))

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
