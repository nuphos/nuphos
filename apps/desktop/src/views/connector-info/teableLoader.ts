import { api } from '../../api'
import { t } from '../../i18n/index.ts'

import type { ConnectorInfo } from './types'

export async function loadTeableInfo(
  teamId: string,
  connectorId: string,
): Promise<ConnectorInfo | null> {
  const item = (await api.atlasListTeableAccounts(teamId)).find((row) => row.id === connectorId)

  if (!item) return null

  // Best-effort: a revoked/expired token must not hide the connector itself.
  const bases = await api.atlasListTeableBases(teamId, item.id).catch(() => null)

  return {
    name: item.label,
    fields: [
      { label: t('Label'), value: item.label },
      { label: t('Base URL'), value: item.baseUrl, mono: true },
      {
        label: t('Bases'),
        value: bases ? bases.map((base) => base.name).join(', ') || '—' : '—',
      },
      ...(item.createdAt
        ? [{ label: t('Connected'), value: new Date(item.createdAt).toLocaleString() }]
        : []),
      { label: t('Connector ID'), value: item.id, mono: true },
    ],
    externalUrl: item.baseUrl.replace(/\/api\/?$/, ''),
    externalLabel: t('Open {name}', { name: 'Teable' }),
  }
}
