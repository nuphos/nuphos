import type { GitlabBindingVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type GitlabBindingRouter = Router<
  '/teams/:teamId/gitlab-bindings/:bindingId',
  { Variables: GitlabBindingVariables }
>
