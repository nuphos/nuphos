import type { TeamAuthVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

/** The area of the route ids: `costDashboards` is the alias older desktop builds call. */
export type DashboardsArea = 'dashboards' | 'costDashboards'

export type DashboardsRouter = Router<
  '/teams/:teamId/dashboards' | '/teams/:teamId/cost-dashboards',
  { Variables: TeamAuthVariables }
>
