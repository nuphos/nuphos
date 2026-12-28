import type { UptimeKumaInstanceVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type UptimeKumaInstanceRouter = Router<
  '/teams/:teamId/uptime-kuma-instances/:instanceId',
  { Variables: UptimeKumaInstanceVariables }
>
