import { getAdminOverview } from '@/lib/admin/overview'

import type { AdminRouter } from '@/routes/admin/auth'

export function registerAdminOverviewRoutes(router: AdminRouter) {
  router.handle('admin.overview.list', async (c) => c.json(await getAdminOverview()))
}
