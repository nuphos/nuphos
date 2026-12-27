import type { TailscaleClientVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type TailscaleClientRouter = Router<
  '/teams/:teamId/tailscale-clients/:clientId',
  { Variables: TailscaleClientVariables }
>
