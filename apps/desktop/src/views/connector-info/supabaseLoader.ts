import { api } from '../../api'
import { t } from '../../i18n/index.ts'

export async function loadSupabaseInfo(teamId: string, connectorId: string) {
  const item = (await api.atlasListSupabaseIntegrations(teamId)).find((i) => i.id === connectorId)

  if (!item) return null

  return {
    name: item.label,
    fields: [
      { label: t('Account'), value: item.handle },
      ...(item.email ? [{ label: t('Email'), value: item.email }] : []),
      { label: t('Access'), value: item.writeEnabled ? t('Can change things') : t('Read-only') },
      ...(item.createdAt
        ? [{ label: t('Connected'), value: new Date(item.createdAt).toLocaleString() }]
        : []),
      { label: t('Connector ID'), value: item.id, mono: true },
    ],
    externalUrl: 'https://www.supabase.com',
    externalLabel: t('Open {name}', { name: 'Supabase' }),
  }
}
