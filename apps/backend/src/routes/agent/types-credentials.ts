import type {
  ManagedConnectorCredentialOption,
  ManagedConnectorId,
} from '@/lib/managed-connector-types'
import type { PersonalCredentialProvider } from '@/models/personal-credentials'

export type AgentCredentialSelection = {
  awsRoleIds?: string[]
  gcpServiceAccountIds?: string[]
  linodeAccountIds?: string[]
  hetznerAccountIds?: string[]
  tencentAccountIds?: string[]
  aliyunAccountIds?: string[]
  volcengineAccountIds?: string[]
  azureAccountIds?: string[]
  huaweiAccountIds?: string[]
  onpremClusterIds?: string[]
  betterStackIntegrationIds?: string[]
  uptimeKumaInstanceIds?: string[]
  linearWorkspaceIds?: string[]
  jiraSiteIds?: string[]
  asanaAccountIds?: string[]
  sentryAccountIds?: string[]
  tailscaleClientIds?: string[]
  zeaburIds?: string[]
  vantaIntegrationIds?: string[]
  secureframeIntegrationIds?: string[]
  resendIntegrationIds?: string[]
  monidIntegrationIds?: string[]
  trelloIntegrationIds?: string[]
  posthogIntegrationIds?: string[]
  figmaIntegrationIds?: string[]
  supabaseIntegrationIds?: string[]
  vercelIntegrationIds?: string[]
  canvaIntegrationIds?: string[]
  plaudAccountIds?: string[]
  githubInstallationIds?: string[]
  gitlabBindingIds?: string[]
  grafanaInstanceIds?: string[]
  sonarqubeIntegrationIds?: string[]
  notionIntegrationIds?: string[]
  upstashAccountIds?: string[]
  cloudflareAccountIds?: string[]
  instaboxAccountIds?: string[]
  managedConnectorIds?: ManagedConnectorId[]
  deviceIds?: string[]
  /** Team remote MCP servers enabled for this conversation. Absent or empty means none. */
  mcpServerIds?: string[]
  teamIdentity?: ('github' | 'linear')[]
  /** The owner's own Personal Credentials this conversation may use, without a team binding. */
  personalCredentialIds?: PersonalCredentialProvider[]
  allCredentials?: boolean
  allDevices?: boolean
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
  azureAccounts: {
    accountId: string
    label: string
    subscriptionId: string
  }[]
  huaweiAccounts: {
    accountId: string
    label: string
    domainId: string
    idpId: string
  }[]
  onpremClusters: {
    clusterId: string
    label: string
    contextName: string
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
  trelloIntegrations?: { integrationId: string; label: string; username: string }[]
  figmaIntegrations?: { integrationId: string; label: string; handle: string }[]
  supabaseIntegrations?: {
    integrationId: string
    label: string
    handle: string
    writeEnabled?: boolean
  }[]
  vercelIntegrations?: {
    integrationId: string
    label: string
    handle: string
    writeEnabled?: boolean
  }[]
  canvaIntegrations?: { integrationId: string; label: string; handle: string }[]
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
  /** The requesting member's own Personal Credentials; nobody else's. */
  personalCredentials: {
    id: string
    provider: PersonalCredentialProvider
    login: string
  }[]
  githubInstallations: {
    // Route key for /teams/:teamId/github-installations/:installationId, and
    // the second argument the github skill's setup script expects.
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
  upstashAccounts: {
    accountId: string
    label: string
    email: string | null
  }[]
  cloudflareAccounts: {
    // Cloudflare's own account id, which is also the route key.
    accountId: string
    accountName: string | null
  }[]
  instaboxAccounts: {
    accountId: string
    label: string
  }[]
  managedConnectors?: ManagedConnectorCredentialOption[]
  devices: {
    deviceId: string
    label: string
    platform: string
    // Online with local exec allowed, i.e. usable right now. A device that is not
    // stays selectable so a selection can keep or drop it.
    available: boolean
    /** Present for a Box (a cloud machine Nuphos made); `ready` once its machine exists, so it can be woken while offline. */
    box?: { ready: boolean }
  }[]
  /**
   * Team remote MCP servers this caller may select on a conversation.
   * Opt-in and administrator-only; non-admins receive no servers (and never URLs).
   */
  mcpServers?: {
    id: string
    name: string
    url?: string
    authType?: 'headers' | 'oauth'
    oauthStatus?: 'not_signed_in' | 'connected' | 'expired'
  }[]
}
