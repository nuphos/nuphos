import { Hono } from 'hono'

import { listDeletionRequests, updateDeletionRequest } from '@/lib/identity/account-deletion'
import { registerAdminAgentRoutes } from '@/routes/admin/agent'
import { requireAdmin } from '@/routes/admin/auth'
import { registerAdminDirectoryRoutes } from '@/routes/admin/directory'
import { registerAdminFaceRoutes } from '@/routes/admin/faces'
import { registerAdminFinopsRoutes } from '@/routes/admin/finops'
import { registerAdminOverviewRoutes } from '@/routes/admin/overview'
import { registerAdminTelemetryRoutes } from '@/routes/admin/telemetry'
import { adminSkillsRouter } from '@/routes/admin-skills'
import { createRouter } from '@/routes/registry/router'

import type { AdminVars } from '@/routes/admin/auth'

const router = createRouter('/admin', new Hono<{ Variables: AdminVars }>())

router.use(requireAdmin)

// Lightweight validation endpoint used by the Admin frontend before it
// renders protected pages. The auth middleware has already verified both the
// Nuphos session and the Administrator role in the configured admin team.
router.handle('admin.session.list', (c) => {
  return c.json({ userId: c.get('adminUserId') })
})

router.handle('admin.accountDeletions.list', async (c) => c.json(await listDeletionRequests()))
router.handle('admin.accountDeletions.update', async (c) =>
  c.json(
    await updateDeletionRequest(
      c.req.param('id'),
      c.get('adminUserId')!,
      await c.req.json().catch(() => null),
    ),
  ),
)

router.include(adminSkillsRouter)

registerAdminAgentRoutes(router)
registerAdminDirectoryRoutes(router)
registerAdminFaceRoutes(router)
registerAdminFinopsRoutes(router)
registerAdminOverviewRoutes(router)
registerAdminTelemetryRoutes(router)

export const adminRoutes = router.mount()
