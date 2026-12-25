import { t } from '../../i18n/index.ts'
import { queryClient } from '../../lib/query/client.ts'
import { fetchMcpServers, mcpOAuthCallbackQuery } from '../../lib/query/mcp-servers.ts'

import { mcpServerAuthType, mcpServerRowStatus } from './mcpServerStatus.ts'

export async function loadMcpServerInfo(teamId: string, connectorId: string) {
  const item = (await fetchMcpServers(teamId)).find((i) => i.id === connectorId)

  if (!item) return null
  const isOAuth = mcpServerAuthType(item) === 'oauth'
  // The row is left out rather than failing the page: an older backend does not have the route.
  const redirectUri = isOAuth
    ? await queryClient.fetchQuery(mcpOAuthCallbackQuery(teamId)).catch(() => null)
    : null

  return {
    name: item.name,
    fields: [
      { label: 'URL', value: item.url, mono: true },
      {
        label: t('Authentication'),
        value: isOAuth ? t('Browser sign-in') : t('Static headers'),
      },
      { label: t('Status'), value: mcpServerRowStatus(item) },
      ...(redirectUri ? [{ label: t('Redirect URL'), value: redirectUri, copy: true }] : []),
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
