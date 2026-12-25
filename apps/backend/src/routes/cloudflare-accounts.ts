import { Hono } from 'hono'

import { requireCloudflareAccount, requireCloudflareMemberAccess } from '@/middleware/auth'
import {
  registerCloudflareAccountRoutes,
  registerCloudflareAdminRoutes,
} from '@/routes/cloudflare-accounts/account'
import { registerCloudflareBindRoutes } from '@/routes/cloudflare-accounts/bind'
import { registerCloudflareD1Routes } from '@/routes/cloudflare-accounts/d1'
import { registerCloudflareKvRoutes } from '@/routes/cloudflare-accounts/kv'
import { registerCloudflarePagesRoutes } from '@/routes/cloudflare-accounts/pages'
import { registerCloudflareR2Routes } from '@/routes/cloudflare-accounts/r2'
import { registerCloudflareR2ObjectRoutes } from '@/routes/cloudflare-accounts/r2-objects'
import { registerCloudflareWorkerRoutes } from '@/routes/cloudflare-accounts/workers'
import { createRouter } from '@/routes/registry/router'

import type { CloudflareAccountVariables, TeamAuthVariables } from '@/middleware/auth'

export { publicView } from '@/routes/cloudflare-accounts/bind'

const router = createRouter(
  '/teams/:teamId/cloudflare-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

registerCloudflareBindRoutes(router)

const account = createRouter(
  '/teams/:teamId/cloudflare-accounts/:accountId',
  new Hono<{ Variables: CloudflareAccountVariables }>(),
)

account.use(requireCloudflareAccount())
registerCloudflareAdminRoutes(account)
// Registered after the admin routes, so it guards only the routes below,
// which all act with the account's credentials.
account.use(requireCloudflareMemberAccess())

registerCloudflareAccountRoutes(account)
registerCloudflareWorkerRoutes(account)
registerCloudflareR2Routes(account)
registerCloudflareR2ObjectRoutes(account)
registerCloudflarePagesRoutes(account)
registerCloudflareD1Routes(account)
registerCloudflareKvRoutes(account)

router.include(account)

export const cloudflareAccountsRoutes = router.mount()
