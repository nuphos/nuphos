import { t } from '../../i18n/index.ts'
import { fetchMcpServers } from '../../lib/query/mcp-servers.ts'

import { mcpServerAuthType, mcpServerRowStatus } from './mcpServerStatus.ts'

export async function loadMcpServerInfo(teamId: string, connectorId: string) {
  const item = (await fetchMcpServers(teamId)).find((i) => i.id === connectorId)

  if (!item) return null
  const isOAuth = mcpServerAuthType(item) === 'oauth'

  return {
    name: item.name,
    fields: [
      { label: 'URL', value: item.url, mono: true },
      {
        label: t('Authentication'),
        value: isOAuth ? t('Browser sign-in') : t('Static headers'),
      },
      { label: t('Status'), value: mcpServerRowStatus(item) },
      ...(isOAuth
        ? [
            ...(item.oauth?.clientId
              ? [{ label: t('Client ID'), value: item.oauth.clientId, mono: true }]
              : []),
            ...(item.oauth?.scopes?.length
              ? [{ label: t('Scopes'), value: item.oauth.scopes.join(', '), mono: true }]
              : []),
          ]
        : [{ label: t('Headers'), value: item.headers.join(', ') || '—', mono: true }]),
      { label: t('Added'), value: new Date(item.createdAt).toLocaleString() },
    ],
    externalUrl: null,
    externalLabel: '',
  }
}
