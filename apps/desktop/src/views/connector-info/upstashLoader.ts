import { api } from '../../api'
import { t } from '../../i18n/index.ts'

export async function loadUpstashInfo(teamId: string, connectorId: string) {
  const item = (await api.atlasListUpstashAccounts(teamId)).find((row) => row.id === connectorId)

  if (!item) return null

  return {
    name: item.label,
    fields: [
      { label: t('Label'), value: item.label },
      { label: t('Account email'), value: item.email },
      ...(item.createdAt
        ? [{ label: t('Connected'), value: new Date(item.createdAt).toLocaleString() }]
        : []),
      { label: t('Connector ID'), value: item.id, mono: true },
    ],
    externalUrl: 'https://console.upstash.com',
    externalLabel: t('Open {name}', { name: 'Upstash Console' }),
  }
}
