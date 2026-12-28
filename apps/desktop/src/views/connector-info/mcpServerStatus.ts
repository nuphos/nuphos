import { t } from '../../i18n/index.ts'

import type { CustomMcpOAuthStatus, McpServerAuthType } from '../../types/mcp-servers.ts'

export function mcpServerAuthType(server: { authType?: McpServerAuthType }): McpServerAuthType {
  return server.authType === 'oauth' ? 'oauth' : 'headers'
}

export function mcpOAuthStatusLabel(status?: CustomMcpOAuthStatus): string {
  if (status === 'connected') return t('Connected · Only me')
  if (status === 'expired') return t('Sign-in expired')

  return t('Not signed in')
}

export function mcpOAuthSignInLabel(status?: CustomMcpOAuthStatus): string {
  return status === 'expired' ? t('Sign in again') : t('Sign in')
}

export function mcpServerRowStatus(server: {
  authType?: McpServerAuthType
  oauthStatus?: CustomMcpOAuthStatus
}): string {
  return mcpServerAuthType(server) === 'oauth'
    ? mcpOAuthStatusLabel(server.oauthStatus)
    : t('Shared')
}

export function mcpServerStatusTone(server: {
  authType?: McpServerAuthType
  oauthStatus?: CustomMcpOAuthStatus
}): 'success' | 'attention' | 'neutral' {
  if (mcpServerAuthType(server) !== 'oauth') return 'success'
  if (server.oauthStatus === 'connected') return 'success'
  if (server.oauthStatus === 'expired') return 'attention'

  return 'neutral'
}
