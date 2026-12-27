import type { BetterStackIntegrationVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type BetterStackIntegrationRouter = Router<
  '/teams/:teamId/betterstack-integrations/:integrationId',
  { Variables: BetterStackIntegrationVariables }
>
