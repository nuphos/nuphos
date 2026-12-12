import { t } from '../../i18n/index.ts'
import { fetchMcpServers } from '../../lib/query/mcp-servers.ts'

export async function loadMcpServerInfo(teamId: string, connectorId: string) {
  const item = (await fetchMcpServers(teamId)).find((i) => i.id === connectorId)

  if (!item) return null

  return {
    name: item.name,
    fields: [
      { label: 'URL', value: item.url, mono: true },
      { label: t('Headers'), value: item.headers.join(', ') || '—', mono: true },
      { label: t('Connected'), value: new Date(item.createdAt).toLocaleString() },
    ],
    externalUrl: null,
    externalLabel: '',
  }
}
