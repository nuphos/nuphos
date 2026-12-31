import type { PersonalCredentialProvider } from '../types/team.ts'

// Mirrors `AgentCredentialSelection` / `AgentCredentialOptions` in the
// backend's routes/agent/types.ts.
export type AgentCredentialSelection = {
  awsRoleIds: string[]
  gcpServiceAccountIds: string[]
  linodeAccountIds: string[]
  hetznerAccountIds: string[]
  tencentAccountIds: string[]
  aliyunAccountIds: string[]
  volcengineAccountIds: string[]
  huaweiAccountIds: string[]
  azureAccountIds: string[]
  onpremClusterIds: string[]
  betterStackIntegrationIds: string[]
  uptimeKumaInstanceIds: string[]
  linearWorkspaceIds: string[]
  jiraSiteIds: string[]
  asanaAccountIds: string[]
  sentryAccountIds: string[]
  posthogIntegrationIds: string[]
  plaudAccountIds: string[]
  tailscaleClientIds: string[]
  zeaburIds: string[]
  vantaIntegrationIds: string[]
  secureframeIntegrationIds: string[]
  resendIntegrationIds: string[]
  monidIntegrationIds: string[]
  trelloIntegrationIds: string[]
  githubInstallationIds: string[]
  gitlabBindingIds: string[]
  grafanaInstanceIds: string[]
  sonarqubeIntegrationIds: string[]
  notionIntegrationIds: string[]
  figmaIntegrationIds: string[]
  supabaseIntegrationIds: string[]
  vercelIntegrationIds: string[]
  canvaIntegrationIds: string[]
  upstashAccountIds: string[]
  cloudflareAccountIds: string[]
  instaboxAccountIds: string[]
  managedConnectorIds: string[]
  deviceIds: string[]
  mcpServerIds: string[]
  /** Providers this conversation acts as the team on, despite the member's Personal Credential. */
  teamIdentity?: PersonalCredentialProvider[]
  /** The member's own Personal Credentials this conversation may use, binding or not. */
  personalCredentialIds?: PersonalCredentialProvider[]
  /** "All": every credential (or computer) the owner can use when read, including ones added later. */
  allCredentials?: boolean
  allDevices?: boolean
}

export type AgentCredentialAccess = AgentCredentialSelection & {
  updatedAt?: string
  updatedBy?: string
}

export type AgentCredentialOptions = {
  awsRoles: {
    roleId: string
    accountId: string
    accountAlias: string | null
    roleArn: string
  }[]
  gcpServiceAccounts: {
    serviceAccountId: string
    projectId: string
    serviceAccountEmail: string
  }[]
  linodeAccounts: {
    accountId: string
    label: string
  }[]
  hetznerAccounts: {
    accountId: string
    label: string
  }[]
  tencentAccounts: {
    accountId: string
    label: string
    roleArn: string
  }[]
  aliyunAccounts: {
    accountId: string
    label: string
    roleArn: string
  }[]
  volcengineAccounts: {
    accountId: string
    label: string
    roleTrn: string
  }[]
  huaweiAccounts: {
    accountId: string
    label: string
    domainId: string
    idpId: string
  }[]
  azureAccounts: {
    accountId: string
    label: string
    subscriptionId: string
  }[]
  onpremClusters: {
    clusterId: string
    label: string
    contextName: string
  }[]
  mcpServers: {
    id: string
    name: string
    url?: string
    authType?: 'headers' | 'oauth'
    oauthStatus?: 'not_signed_in' | 'connected' | 'expired'
  }[]
  betterStackIntegrations: {
    integrationId: string
    label: string
    hasUptimeApiToken: boolean
    hasTelemetryApiToken: boolean
  }[]
  uptimeKumaInstances: {
    instanceId: string
    label: string
    baseUrl: string
    authType: 'password' | 'token'
  }[]
  linearWorkspaces: {
    workspaceId: string
    label: string
    workspaceName: string
  }[]
  jiraSites: {
    siteId: string
    label: string
    siteUrl: string
  }[]
  asanaAccounts: {
    accountId: string
    label: string
    accountEmail: string | null
  }[]
  sentryAccounts: {
    accountId: string
    label: string
    userEmail: string | null
  }[]
  posthogIntegrations: {
    integrationId: string
    label: string
    apiBaseUrl: string
    projects: { id: number; name: string }[]
  }[]
  plaudAccounts: {
    bindingId: string
    label: string
  }[]
  tailscaleClients: {
    clientId: string
    label: string
    oauthClientId: string
  }[]
  zeaburProviders: {
    zeaburId: string
    kind: 'user' | 'team'
    name: string
  }[]
  vantaIntegrations: {
    integrationId: string
    label: string
    authType: 'client_credentials' | 'oauth'
  }[]
  secureframeIntegrations: {
    integrationId: string
    label: string
    region: 'us' | 'uk'
  }[]
  resendIntegrations: {
    integrationId: string
    label: string
    permission: 'full_access' | 'sending_access'
  }[]
  monidIntegrations?: {
    integrationId: string
    label: string
    vaultOwnerUserId: string
    vaultItemName: string
  }[]
  trelloIntegrations: { integrationId: string; label: string; username: string }[]
  githubInstallations: {
    installationId: string
    accountLogin: string
    accountType: 'User' | 'Organization'
  }[]
  gitlabBindings: {
    bindingId: string
    hostUrl: string
    username: string
  }[]
  grafanaInstances: {
    instanceId: string
    name: string
    grafanaUrl: string
  }[]
  sonarqubeIntegrations: {
    integrationId: string
    label: string
    baseUrl: string
  }[]
  notionIntegrations: {
    integrationId: string
    label: string
    workspaceName: string | null
  }[]
  figmaIntegrations: { integrationId: string; label: string; handle: string }[]
  supabaseIntegrations: { integrationId: string; label: string; handle: string }[]
  vercelIntegrations: { integrationId: string; label: string; handle: string }[]
  canvaIntegrations: { integrationId: string; label: string; handle: string }[]
  upstashAccounts: {
    accountId: string
    label: string
    email: string | null
  }[]
  cloudflareAccounts: {
    accountId: string
    accountName: string | null
  }[]
  instaboxAccounts: {
    accountId: string
    label: string
  }[]
  managedConnectors?: {
    id: 'monid'
    label: string
    status: 'included' | 'exhausted'
    includedUsd: number
    spentUsd: number
    heldUsd: number
    resetsAt: string
  }[]
  /** The requesting member's own Personal Credentials. */
  personalCredentials: {
    provider: PersonalCredentialProvider
    login: string
    // Older backends omit it.
    status?: 'connected' | 'reconnect_required'
  }[]
  devices: {
    deviceId: string
    label: string
    platform: string
    // Online with local exec allowed. Older backends list only those and omit it.
    available?: boolean
  }[]
}

export type AgentConversationCredentialsResponse = {
  credentialAccess: AgentCredentialAccess
  options: AgentCredentialOptions
}
