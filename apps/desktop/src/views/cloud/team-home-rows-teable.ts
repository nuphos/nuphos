import { api } from '../../api'
import { t } from '../../i18n/index.ts'

import type { IntegrationPlatformRow, OpenConnectorInfo } from './team-home-bind'
import type { TeableAccount } from '../../types'

export function buildTeableRows(
  accounts: TeableAccount[],
  teamId: string,
  onOpenConnectorInfo: OpenConnectorInfo,
): IntegrationPlatformRow[] {
  return accounts.map((account) => ({
    key: `teable:${account.id}`,
    provider: 'teable' as const,
    account: account.label,
    principal: account.baseUrl,
    status: t('Teable account'),
    onAction: () =>
      onOpenConnectorInfo({
        provider: 'teable',
        connectorId: account.id,
        name: account.label,
      }),
    onDelete: () => api.atlasUnbindTeableAccount(teamId, account.id),
  }))
}
