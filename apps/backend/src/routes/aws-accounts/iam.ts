import { getAwsIamPermissions } from '@/lib/byos/aws-iam'

import type { AwsAccountRouter } from '@/routes/aws-accounts/router'

export function registerAwsIamRoutes(router: AwsAccountRouter): void {
  router.handle('teams.awsAccounts.iamPermissions.list', async (c) => {
    const result = await getAwsIamPermissions(c.get('awsRoleArn'))

    return c.json(result)
  })
}
