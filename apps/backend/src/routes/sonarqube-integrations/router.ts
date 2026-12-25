import type { SonarqubeIntegrationVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type SonarqubeIntegrationRouter = Router<
  '/teams/:teamId/sonarqube-integrations/:integrationId',
  { Variables: SonarqubeIntegrationVariables }
>
