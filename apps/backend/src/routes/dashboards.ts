import { Hono } from 'hono'

import { registerDashboardAlertRoutes } from '@/routes/dashboards/alerts'
import { registerDashboardRoutes } from '@/routes/dashboards/dashboards'
import { registerDashboardExecutionRoutes } from '@/routes/dashboards/execution'
import { registerDashboardPanelRoutes } from '@/routes/dashboards/panels'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { DashboardsArea, DashboardsRouter } from '@/routes/dashboards/router'

export {
  appendScriptVersion,
  serializeDashboard,
  serializePanel,
  serializeSnapshot,
} from '@/routes/dashboards/serialize'

const router = createRouter(
  '/teams/:teamId/dashboards',
  new Hono<{ Variables: TeamAuthVariables }>(),
)
const costRouter = createRouter(
  '/teams/:teamId/cost-dashboards',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

function registerRoutes(target: DashboardsRouter, area: DashboardsArea): void {
  registerDashboardRoutes(target, area)
  registerDashboardPanelRoutes(target, area)
  registerDashboardExecutionRoutes(target, area)
  registerDashboardAlertRoutes(target, area)
}

registerRoutes(router, 'dashboards')
registerRoutes(costRouter, 'costDashboards')

export const nuphosDashboardsRoutes = router.mount()
export const costDashboardsRoutes = costRouter.mount()
