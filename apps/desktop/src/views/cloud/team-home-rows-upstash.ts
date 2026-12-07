import { api } from '../../api'
import { t } from '../../i18n/index.ts'

import type { IntegrationPlatformRow, OpenConnectorInfo } from './team-home-bind'
import type { UpstashAccount } from '../../types'

export function buildUpstashRows(
  accounts: UpstashAccount[],
  teamId: string,
  onOpenConnectorInfo: OpenConnectorInfo,
): IntegrationPlatformRow[] {
  return accounts.map((account) => ({
    key: `upstash:${account.id}`,
    provider: 'upstash' as const,
    account: account.label,
    principal: account.email,
    status: t('Upstash account'),
    onAction: () =>
      onOpenConnectorInfo({
        provider: 'upstash',
        connectorId: account.id,
        name: account.label,
      }),
    onDelete: () => api.atlasUnbindUpstashAccount(teamId, account.id),
  }))
}
