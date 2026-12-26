import { Hono } from 'hono'

import { requireAwsAccount, requireAwsMemberAccess } from '@/middleware/auth'
import { registerAwsAccessRoutes } from '@/routes/aws-accounts/access'
import { registerAwsBindRoutes } from '@/routes/aws-accounts/bind'
import { registerAwsComputeRoutes } from '@/routes/aws-accounts/compute'
import { registerAwsCredentialRoutes } from '@/routes/aws-accounts/credentials'
import { registerAwsEc2Routes } from '@/routes/aws-accounts/ec2'
import { registerAwsIamRoutes } from '@/routes/aws-accounts/iam'
import { registerAwsObservabilityRoutes } from '@/routes/aws-accounts/observability'
import { registerAwsResourceRoutes } from '@/routes/aws-accounts/resources'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables, AwsAccountVariables } from '@/middleware/auth'

export { awsAccountsView } from '@/routes/aws-accounts/bind'

const router = createRouter(
  '/teams/:teamId/aws-accounts',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

registerAwsBindRoutes(router)

const account = createRouter(
  '/teams/:teamId/aws-accounts/:accountId',
  new Hono<{ Variables: AwsAccountVariables }>(),
)

account.use(requireAwsAccount())

registerAwsAccessRoutes(account)
// Administrator-only, and registered before the member-access gate for the same
// reason /access is: managing a binding is not using it.

account.use(requireAwsMemberAccess())

registerAwsEc2Routes(account)
registerAwsCredentialRoutes(account)
registerAwsComputeRoutes(account)
registerAwsObservabilityRoutes(account)
registerAwsResourceRoutes(account)
registerAwsIamRoutes(account)

router.include(account)

export const awsAccountsRoutes = router.mount()
