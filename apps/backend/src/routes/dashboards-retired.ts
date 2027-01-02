import { AppError } from '@/lib/errors'

import type { Env, Hono } from 'hono'

// Dashboards are now Boards. Older Desktop builds and skills still call these
// paths, so they are told to update instead of getting a bare 404.
export function registerRetiredDashboardRoutes<E extends Env>(team: Hono<E>): void {
  for (const path of ['/dashboards', '/cost-dashboards']) {
    for (const pattern of [path, `${path}/*`]) {
      // The registry has no route id per method for a catch-all that serves nothing.
      // eslint-disable-next-line nuphos/no-raw-route-registration
      team.all(pattern, () => {
        throw new AppError(
          410,
          'dashboards_retired',
          'Dashboards are now Boards. Update Nuphos to keep using them.',
        )
      })
    }
  }
}
