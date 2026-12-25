import { config } from '@/config'
import { assumeRoleAsConnector, sanitizeSessionName } from '@/lib/byos/aws'
import { AppError } from '@/lib/errors'
import { requireTeamRole } from '@/middleware/auth'

import type { AwsAccountRouter } from '@/routes/aws-accounts/router'

/** Team-scoped credential export declared by the public API contract. Minting
 * cloud credentials is write-level, so viewers are excluded. */
export function registerAwsCredentialRoutes(router: AwsAccountRouter): void {
  router.use('/credentials', requireTeamRole('ADMINISTRATOR', 'EDITOR'))
  router.handle('teams.awsCredentials.get', async (c) => {
    const binding = c.get('awsBinding')

    // Match the GCP credential route: IAM-write break-glass credentials must
    // never leave the backend, even when explicitly selected by an admin.
    if (binding.purpose === 'permission-admin') {
      throw new AppError(
        403,
        'permission_admin_no_credential_export',
        'Credentials for a permission-admin role cannot be exported; use the scoped IAM grant/revoke endpoints instead',
      )
    }
    const temp = await assumeRoleAsConnector(c.get('awsRoleArn'), {
      sessionName: sanitizeSessionName(`nuphos-user-${c.get('userId')}`),
    })
    const expiresAt = new Date(Date.now() + config.byos.aws.sessionDurationSec * 1000)

    c.header('X-Credentials-Expires-At', expiresAt.toISOString())

    return c.json({
      accessKeyId: temp.accessKeyId,
      secretAccessKey: temp.secretAccessKey,
      sessionToken: temp.sessionToken,
      expiresAt: expiresAt.toISOString(),
    })
  })
}
