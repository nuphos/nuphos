import type { TeamAuthVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type OnpremClustersRouter = Router<
  '/teams/:teamId/onprem-clusters',
  { Variables: TeamAuthVariables }
>
