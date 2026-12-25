import type { GithubInstallationVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type GithubInstallationRouter = Router<
  '/teams/:teamId/github-installations/:installationId',
  { Variables: GithubInstallationVariables }
>
