import { t } from '../../../i18n/index.ts'

import type { AgentCredentialOptions, AgentCredentialSelection } from '../../../api'

export const MIN_WIDTH_VW = 20
export const MAX_WIDTH_VW = 50
export const DEFAULT_WIDTH_VW = 36
export const AGENT_WIDTH_KEY = 'nuphos.agentWidthVw'
export const AGENT_PLACEHOLDER_PROMPTS = [
  t('Review the open pull requests in our main repo.'),
  t('Triage the newest Linear issues and draft fixes.'),
  t('Analyze a 500 error trace from today.'),
  t('Deploy a repo from GitHub to Cloud Run using a GitHub Action.'),
  t('Set up a Grafana dashboard for my EC2 instances.'),
  t('Update a DNS record in Cloudflare.'),
  t('Summarize what the team shipped this week.'),
  t('Investigate an ongoing incident.'),
] as const
// Static placeholder for the in-conversation composer. The rotating example
// prompts above are a hero-only (new chat) affordance — cycling them in an
// ongoing conversation reads as the input flickering.
export const AGENT_COMPACT_PLACEHOLDER = t('Ask a follow-up...')
export const AGENT_QUEUE_PLACEHOLDER = t('Queue a follow-up — sends when this turn ends…')
export const SANDBOX_EXPIRED_MESSAGE =
  'The agent sandbox expired while running this command. A fresh sandbox will be used for the next step.'
export const STREAM_CHUNK_SIZES = {
  short: 12,
  medium: 24,
  long: 52,
  backlog: 112,
}
export const STREAM_DELAY_MS = {
  normal: 64,
  busy: 38,
  backlog: 18,
}
export const CREDENTIAL_SYNC_DEBOUNCE_MS = 500
export const CREDENTIAL_FOCUS_REFRESH_DEBOUNCE_MS = 1000
export const EMPTY_CREDENTIAL_ACCESS: AgentCredentialSelection = {
  awsRoleIds: [],
  gcpServiceAccountIds: [],
  linodeAccountIds: [],
  hetznerAccountIds: [],
  tencentAccountIds: [],
  aliyunAccountIds: [],
  volcengineAccountIds: [],
  huaweiAccountIds: [],
  azureAccountIds: [],
  onpremClusterIds: [],
  betterStackIntegrationIds: [],
  uptimeKumaInstanceIds: [],
  linearWorkspaceIds: [],
  jiraSiteIds: [],
  asanaAccountIds: [],
  sentryAccountIds: [],
  posthogIntegrationIds: [],
  plaudAccountIds: [],
  tailscaleClientIds: [],
  zeaburIds: [],
  vantaIntegrationIds: [],
  secureframeIntegrationIds: [],
  resendIntegrationIds: [],
  monidIntegrationIds: [],
  trelloIntegrationIds: [],
  githubInstallationIds: [],
  gitlabBindingIds: [],
  grafanaInstanceIds: [],
  sonarqubeIntegrationIds: [],
  notionIntegrationIds: [],
  figmaIntegrationIds: [],
  supabaseIntegrationIds: [],
  vercelIntegrationIds: [],
  canvaIntegrationIds: [],
  upstashAccountIds: [],
  cloudflareAccountIds: [],
  instaboxAccountIds: [],
  managedConnectorIds: [],
  deviceIds: [],
  mcpServerIds: [],
}

export const EMPTY_CREDENTIAL_OPTIONS: AgentCredentialOptions = {
  awsRoles: [],
  gcpServiceAccounts: [],
  linodeAccounts: [],
  hetznerAccounts: [],
  tencentAccounts: [],
  aliyunAccounts: [],
  volcengineAccounts: [],
  huaweiAccounts: [],
  azureAccounts: [],
  onpremClusters: [],
  betterStackIntegrations: [],
  uptimeKumaInstances: [],
  linearWorkspaces: [],
  jiraSites: [],
  asanaAccounts: [],
  sentryAccounts: [],
  posthogIntegrations: [],
  plaudAccounts: [],
  tailscaleClients: [],
  zeaburProviders: [],
  vantaIntegrations: [],
  secureframeIntegrations: [],
  resendIntegrations: [],
  monidIntegrations: [],
  trelloIntegrations: [],
  githubInstallations: [],
  gitlabBindings: [],
  grafanaInstances: [],
  sonarqubeIntegrations: [],
  notionIntegrations: [],
  figmaIntegrations: [],
  supabaseIntegrations: [],
  vercelIntegrations: [],
  canvaIntegrations: [],
  upstashAccounts: [],
  cloudflareAccounts: [],
  instaboxAccounts: [],
  managedConnectors: [],
  personalCredentials: [],
  devices: [],
  mcpServers: [],
}

export const CONVERSATION_SWITCHER_LIMIT = 15
