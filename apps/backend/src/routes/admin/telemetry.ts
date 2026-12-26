import { AppError } from '@/lib/errors'
import { setTelemetryEnabled, telemetryStatus } from '@/lib/telemetry/report'

import type { AdminRouter } from '@/routes/admin/auth'

export function registerAdminTelemetryRoutes(router: AdminRouter) {
  router.handle('admin.telemetry.list', async (c) => c.json(await telemetryStatus()))
  router.handle('admin.telemetry.put', async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    const enabled = (body as { enabled?: unknown } | null)?.enabled

    if (typeof enabled !== 'boolean') {
      throw new AppError(400, 'invalid_request', '`enabled` must be a boolean')
    }

    return c.json(await setTelemetryEnabled(enabled))
  })
}
