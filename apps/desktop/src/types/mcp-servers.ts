export type McpServerAuthType = 'headers' | 'oauth'

export type CustomMcpOAuthStatus = 'not_signed_in' | 'connected' | 'expired'

export type TeamMcpServerOAuthConfig = {
  clientId: string | null
  hasClientSecret: boolean
  scopes: string[]
}

export type TeamMcpServer = {
  id: string
  name: string
  url: string
  authType?: McpServerAuthType
  headers: string[]
  oauthStatus?: CustomMcpOAuthStatus
  oauth?: TeamMcpServerOAuthConfig
  createdAt: string
  updatedAt: string
}

/** Why the saved headers could not read the server's tool list. */
export type McpConnectionFailure = {
  ok: false
  reason: 'rejected' | 'http' | 'timeout' | 'blocked' | 'unreachable' | 'invalid_response'
  status?: number
  offersSignIn?: boolean
}

export type McpConnectionCheck = { ok: true } | McpConnectionFailure

export type McpServerHeaderInput = {
  name: string
  /** Omit to keep the stored encrypted value when editing. */
  value?: string
}

export type McpServerOAuthInput = {
  clientId?: string | null
  /** Omit to keep the stored encrypted secret when editing. */
  clientSecret?: string | null
  scopes?: string[]
}

export type McpServerInput = {
  name: string
  url: string
  authType?: McpServerAuthType
  headers?: McpServerHeaderInput[]
  oauth?: McpServerOAuthInput
}
