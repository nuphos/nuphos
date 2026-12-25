import type { AwsAccountVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'

export type AwsAccountRouter = Router<
  '/teams/:teamId/aws-accounts/:accountId',
  { Variables: AwsAccountVariables }
>
