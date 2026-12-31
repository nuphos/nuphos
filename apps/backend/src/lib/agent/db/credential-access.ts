import type { CredentialAllFlags } from './access'
import type { ManagedConnectorId } from '@/lib/managed-connector-types'
import type { PersonalCredentialProvider } from '@/models/personal-credentials'

/** Which team bindings a conversation selected; see routes/agent/team-scope.ts. */
export type AgentCredentialAccess = {
  awsRoleIds: string[]
  gcpServiceAccountIds: string[]
  linodeAccountIds: string[]
  hetznerAccountIds: string[]
  tencentAccountIds?: string[]
  aliyunAccountIds?: string[]
  volcengineAccountIds?: string[]
  azureAccountIds?: string[]
  huaweiAccountIds?: string[]
  onpremClusterIds?: string[] // optional: older docs predate on-prem relay clusters
  betterStackIntegrationIds: string[]
  uptimeKumaInstanceIds: string[]
  // Optional for docs written before Linear joined the session-isolation tier.
  linearWorkspaceIds?: string[]
  jiraSiteIds: string[]
  asanaAccountIds: string[]
  // Optional for docs written before Sentry joined the session-isolation tier.
  sentryAccountIds?: string[]
  tailscaleClientIds: string[]
  zeaburIds: string[]
  vantaIntegrationIds: string[]
  secureframeIntegrationIds: string[]
  // Optional for docs written before Resend joined the session-isolation tier.
  resendIntegrationIds?: string[]
  monidIntegrationIds?: string[]
  trelloIntegrationIds?: string[]
  posthogIntegrationIds?: string[]
  figmaIntegrationIds?: string[]
  supabaseIntegrationIds?: string[]
  vercelIntegrationIds?: string[]
  canvaIntegrationIds?: string[]
  plaudAccountIds?: string[]
  // Optional for docs written before these left self-discovery for selection.
  githubInstallationIds?: string[]
  gitlabBindingIds?: string[]
  grafanaInstanceIds?: string[]
  sonarqubeIntegrationIds?: string[]
  notionIntegrationIds?: string[]
  upstashAccountIds?: string[]
  cloudflareAccountIds?: string[]
  instaboxAccountIds?: string[]
  managedConnectorIds?: ManagedConnectorId[]
  // Optional for docs older than device selection; devices are user-owned, never team-shared.
  deviceIds?: string[]
  mcpServerIds?: string[] // remote MCP servers ticked here; absent or empty selects none
  teamIdentity?: ('github' | 'linear')[] // act as the team, not a member's Personal Credential
  personalCredentialIds?: PersonalCredentialProvider[] // the owner's own, with no team binding
  updatedAt: Date
  updatedBy: string
} & CredentialAllFlags
