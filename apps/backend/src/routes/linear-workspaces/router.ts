import type { LinearWorkspaceVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type LinearWorkspaceRouter = Router<
  '/teams/:teamId/linear-workspaces/:bindingId',
  { Variables: LinearWorkspaceVariables }
>
