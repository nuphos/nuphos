import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { CUSTOM_MCP_PROVIDER } from '@/models'

export function customMcpOAuthCallbackUrl(): string | null {
  const base = publicBackendUrl()

  return base?.startsWith('https://')
    ? `${base.replace(/\/$/u, '')}/personal-credentials/${CUSTOM_MCP_PROVIDER}/callback`
    : null
}

/** Client ID Metadata Document for authorization servers that read one instead of registering us. */
export function customMcpClientMetadata() {
  const redirectUri = customMcpOAuthCallbackUrl()

  if (!redirectUri) return null

  return {
    client_id: redirectUri.replace(/callback$/u, 'client-metadata.json'),
    client_name: 'Nuphos',
    client_uri: 'https://nuphos.ai',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}
