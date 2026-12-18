// The drill-down a team page's path segment names; the name is a placeholder
// until the page loads the real one.
import { parseDashboardViewRange } from '../../dashboards/view/range.ts'

import { isPlainRouteId } from './parseShared.ts'

import type { NavigationSnapshot } from './types.ts'

export function architectureDetailOf(diagramId: string | undefined): Partial<NavigationSnapshot> {
  return isPlainRouteId(diagramId)
    ? { architectureDetail: { diagramId, diagramName: 'Diagram' } }
    : {}
}

export function designDetailOf(designId: string | undefined): Partial<NavigationSnapshot> {
  return isPlainRouteId(designId) ? { designDetail: { designId, designName: 'Design' } } : {}
}

export function dashboardDetailOf(
  dashboardId: string | undefined,
  query: URLSearchParams,
): Partial<NavigationSnapshot> {
  if (!isPlainRouteId(dashboardId)) return {}
  const viewRange = parseDashboardViewRange(query)

  return {
    nuphosDashboard: {
      dashboardId,
      dashboardName: 'Dashboard',
      ...(viewRange ? { viewRange } : {}),
    },
  }
}
