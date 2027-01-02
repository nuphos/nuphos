import { ObjectId } from 'mongodb'

import { boardPageHtml } from '@/lib/dashboards/board-conversion-page'
import { headCode, panelExecutionPrincipal } from '@/lib/dashboards/exec/params'
import { nextScheduledRefresh } from '@/lib/dashboards/refresh-cadence'

import type { DashboardPanel, DashboardPanelSnapshot, HomeLayout, NuphosDashboard } from '@/models'
import type { Board, BoardRunner } from '@/models/boards'

// The last N UTC days including today, or a calendar month, as `presetWindow`
// computes them. It is text because it runs inside the converted script.
const ROLLING_WINDOW = `(preset) => {
  const now = new Date()
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate()
  const end = Date.UTC(y, m, d, 23, 59, 59, 999)
  if (preset === 'thisMonth') return [Date.UTC(y, m, 1), end]
  if (preset === 'prevMonth') return [Date.UTC(y, m - 1, 1), Date.UTC(y, m, 0, 23, 59, 59, 999)]
  const days = preset === 'last7' ? 7 : preset === 'last14' ? 14 : 30
  return [Date.UTC(y, m, d - (days - 1)), end]
}`

/**
 * A runner gets only `teamId`, `boardId` and `runnerId`, so the converted script
 * starts by adding what its panel used to get: the static params and the
 * Dashboard's time range.
 */
export function paramsPrelude(dashboard: NuphosDashboard, panel: DashboardPanel): string {
  const { teamId: _, ...staticParams } = panel.staticParams ?? {}
  const { periodStart, periodEnd, granularity } = dashboard.timeRange
  const params = JSON.stringify({ ...staticParams, granularity: granularity ?? 'day' })
  const range = dashboard.rangePreset
    ? `(${ROLLING_WINDOW})(${JSON.stringify(dashboard.rangePreset)})`
    : JSON.stringify([periodStart.getTime(), periodEnd.getTime()])

  // `globalThis`, because the script may declare its own `params`.
  return `// Added when this Dashboard panel became a Board runner.
{
  const [from, to] = ${range}
  Object.assign(globalThis.params, ${params}, {
    periodStart: new Date(from).toISOString(),
    periodEnd: new Date(to).toISOString(),
  })
}
`
}

/** The panels in the order the Dashboard shows them: its layout, then any left out of it. */
export function orderedPanels(dashboard: NuphosDashboard, panels: DashboardPanel[]) {
  const place = new Map(dashboard.layout.map((cell, index) => [cell.panelId.toHexString(), index]))
  const at = (panel: DashboardPanel) => place.get(panel._id.toHexString()) ?? place.size

  return [...panels].sort((a, b) => at(a) - at(b))
}

/** Which runner of its converted Board each panel became. */
export function runnersByPanel(dashboard: NuphosDashboard, panels: DashboardPanel[], board: Board) {
  return new Map(
    orderedPanels(dashboard, panels).map((panel, index) => [
      panel._id.toHexString(),
      board.runners![index]!.id,
    ]),
  )
}

// The most runner cards a home layout can hold.
const MAX_RUNNER_PINS = 50

/**
 * A home layout with its pins of this Dashboard's panels turned into pins of the
 * runners they became, each card in the same place. `runnerOf` maps panel ids to
 * runner ids. Null when the layout pins none of them.
 */
export function withRunnerPins(
  layout: HomeLayout,
  boardId: string,
  runnerOf: Map<string, string>,
): HomeLayout | null {
  const runners = layout.runners ?? []
  const moved = layout.panels
    .filter((pin) => pin.dashboardId === boardId && runnerOf.has(pin.panelId))
    .slice(0, MAX_RUNNER_PINS - runners.length)

  if (!moved.length) return null
  const cell = new Map(
    moved.map((pin) => [
      `panel:${boardId}/${pin.panelId}`,
      `runner:${boardId}/${runnerOf.get(pin.panelId)!}`,
    ]),
  )

  return {
    ...layout,
    panels: layout.panels.filter((pin) => !moved.includes(pin)),
    runners: [...runners, ...moved.map((pin) => ({ boardId, itemId: runnerOf.get(pin.panelId)! }))],
    ...(layout.grid
      ? { grid: layout.grid.map((at) => ({ ...at, i: cell.get(at.i) ?? at.i })) }
      : {}),
  }
}

/**
 * The Board a Dashboard becomes. It takes the Dashboard's id, so an old link
 * can find it. A personal Dashboard becomes its creator's private Board. Each
 * panel becomes a runner that runs as the same member on the same schedule,
 * with an item holding the panel's last successful result.
 */
export function dashboardBoard(
  dashboard: NuphosDashboard,
  panels: DashboardPanel[],
  lastSuccessful: Map<string, DashboardPanelSnapshot>,
  now = new Date(),
): Board {
  const cadence = dashboard.cadence ?? null
  const converted = orderedPanels(dashboard, panels).map((panel) => {
    const { code, authoredBy } = headCode(panel)
    const runner: BoardRunner = {
      // Not the panel's id: a script token looks up panels before runners.
      id: new ObjectId().toHexString(),
      code: paramsPrelude(dashboard, panel) + code,
      cadence,
      ...(cadence ? { nextRunAt: nextScheduledRefresh(cadence, now) } : {}),
      ...(panel.credentialAccess ? { credentialAccess: panel.credentialAccess } : {}),
      authoredBy: panelExecutionPrincipal(panel, authoredBy),
      createdAt: now,
      updatedAt: now,
    }
    const last = lastSuccessful.get(panel._id.toHexString())
    const data = last?.output
      ? { output: last.output, ranAt: (last.finishedAt ?? last.requestedAt).toISOString() }
      : {}

    return {
      runner,
      item: { id: runner.id, version: 1, dataJson: JSON.stringify(data) },
      card: { id: runner.id, title: panel.title },
    }
  })

  return {
    _id: dashboard._id,
    teamId: dashboard.teamId.toHexString(),
    title: dashboard.name.slice(0, 200),
    html: boardPageHtml(converted.map((panel) => panel.card)),
    botId: null,
    ...(dashboard.visibility === 'personal'
      ? { createdBy: dashboard.createdBy, visibility: 'private' as const }
      : {}),
    items: converted.map((panel) => panel.item),
    runners: converted.map((panel) => panel.runner),
    createdAt: dashboard.createdAt,
    updatedAt: now,
  }
}
