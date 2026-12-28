import type { GcpProjectVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type GcpProjectRouter = Router<
  '/teams/:teamId/gcp-projects/:projectId',
  { Variables: GcpProjectVariables }
>
