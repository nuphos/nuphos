import { handleBindingAccess } from '@/lib/byos/access-routes'
import { parseObjectId } from '@/lib/objectid'
import { disconnectBinding, requireCanDisconnect, requireTeamRole } from '@/middleware/auth'
import { teamByosBindings } from '@/models'

import type { AwsAccountRouter } from '@/routes/aws-accounts/router'

export function registerAwsAccessRoutes(router: AwsAccountRouter): void {
  handleBindingAccess(
    router,
    { get: 'teams.awsAccounts.access.list', put: 'teams.awsAccounts.access.put' },
    'awsRoles',
    (c) => c.get('awsBinding'),
  )

  router.handle(
    'teams.awsAccounts.delete',
    requireTeamRole('ADMINISTRATOR'),
    requireCanDisconnect('awsBinding'),
    async (c) => {
      const teamId = parseObjectId(c.get('teamId'), 'teamId')
      const roleId = c.get('awsBinding').id

      await disconnectBinding(c, teamId, 'awsRoles', { id: roleId })

      return c.body(null, 204)
    },
  )
}
