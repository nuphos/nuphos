import { useEffect } from 'react'

import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { deleteMcpServer, disconnectMcpServerOAuth } from '../../lib/query/mcp-servers'
import { connectCustomMcpServer, CUSTOM_MCP_OAUTH_CHANGED } from '../settings/personalCredentials'

import {
  mcpOAuthSignInLabel,
  mcpServerAuthType,
  mcpServerRowStatus,
  mcpServerStatusTone,
} from './mcpServerStatus'

import type { TeamMcpServer } from '../../types/mcp-servers'
import type { ConnectorInfoAction } from './ConnectorInfoPage'

export function useCustomMcpOAuthReload(enabled: boolean, onReload: () => void) {
  useEffect(() => {
    if (!enabled) return
    window.addEventListener(CUSTOM_MCP_OAUTH_CHANGED, onReload)

    return () => window.removeEventListener(CUSTOM_MCP_OAUTH_CHANGED, onReload)
  }, [enabled, onReload])
}

export function mcpServerConnectionMeta({
  teamId,
  server,
  isAdmin,
  onEdit,
  onChanged,
}: {
  teamId: string
  server: TeamMcpServer | null
  isAdmin: boolean
  onEdit: (server: TeamMcpServer) => void
  onChanged: () => void
}): {
  statusLabel?: string
  statusTone?: 'success' | 'attention' | 'neutral'
  actions: ConnectorInfoAction[]
  disconnectAction?: () => Promise<void>
  disconnectLabel?: string
} {
  if (!server) return { actions: [] }
  const isOAuth = mcpServerAuthType(server) === 'oauth'
  const actions: ConnectorInfoAction[] = []

  if (isOAuth) {
    if (server.oauthStatus !== 'connected') {
      actions.push({
        label: mcpOAuthSignInLabel(server.oauthStatus),
        onOpen: () => void connectCustomMcpServer(teamId, server.id),
      })
    }
    if (server.oauthStatus === 'connected' || server.oauthStatus === 'expired') {
      actions.push({
        label: t('Disconnect'),
        onOpen: () => {
          void disconnectMcpServerOAuth(teamId, server.id)
            .then(onChanged)
            .catch((err: unknown) => toast.apiError(t('Could not disconnect'), err))
        },
      })
    }
  }
  if (isAdmin) {
    actions.push({ label: t('Edit'), onOpen: () => onEdit(server) })
  }

  return {
    statusLabel: mcpServerRowStatus(server),
    statusTone: mcpServerStatusTone(server),
    actions,
    disconnectAction: isAdmin ? () => deleteMcpServer(teamId, server.id) : undefined,
    ...(isOAuth && isAdmin ? { disconnectLabel: t('Remove server') } : {}),
  }
}
