import type {
  BetterStackIntegration,
  TailscaleOAuthClient,
  UptimeKumaInstance,
  ZeaburProvider,
} from './infra-integrations.ts'
import type { DiscordConnection, LarkInstallation, SlackInstallation } from './messaging'
import type {
  AsanaAccount,
  GithubInstallation,
  GitlabBinding,
  GrafanaInstance,
  JiraSite,
  LinearWorkspace,
  OnpremCluster,
  SentryAccount,
} from './onprem-git.ts'
import type { FigmaIntegration } from './figma.ts'
import type { SupabaseIntegration } from './supabase.ts'
import type { VercelIntegration } from './vercel.ts'
import type { CanvaIntegration } from './canva.ts'
import type { PlaudAccount } from './plaud.ts'
import type { PosthogIntegration } from './posthog.ts'
import type {
  AliyunAccount,
  AwsAccount,
  AzureAccount,
  CloudflareAccount,
  GcpProject,
  HetznerAccount,
  HuaweiAccount,
  InstaboxAccount,
  LinodeAccount,
  NotionIntegration,
  ResendIntegration,
  TrelloIntegration,
  SecureframeIntegration,
  SonarqubeIntegration,
  TencentAccount,
  UpstashAccount,
  VantaIntegration,
  VolcengineAccount,
} from './provider-accounts.ts'
import type { SocialProvider } from './team.ts'

// ---------- Monitoring overview (BYOS aggregation) ----------

export type MonitoringOverviewRow = {
  provider: 'betterstack' | 'grafana' | 'gcp'
  integrationId: string
  integrationLabel: string
  providerResourceId: string
  kind: 'monitor' | 'heartbeat' | 'alert-rule' | 'alert-policy' | 'uptime-check'
  name: string
  status: 'up' | 'down' | 'paused' | 'pending' | 'unknown'
  statusLabel: string
  target: string | null
  lastIncidentAt: string | null
  providerUrl: string | null
}

export type MonitoringOverview = {
  rows: MonitoringOverviewRow[]
  providerErrors: {
    provider: 'betterstack' | 'grafana' | 'gcp'
    integrationId: string
    integrationLabel: string
    message: string
  }[]
}

// ---------- File transfer ----------

export type FileTransferFile = {
  id: string
  fileName: string
  relPath: string
  size: number | null
  contentType: string | null
  status: 'pending' | 'ready' | 'failed' | 'expired'
  downloadUrl?: string
}

export type FileTransferGroup = {
  groupId: string
  direction: 'upload' | 'download'
  status: 'pending' | 'ready' | 'partial' | 'failed' | 'expired'
  label: string | null
  // ISO timestamp of the push. The chat anchors a download card to the turn it
  // came from by comparing this against the assistant messages' times.
  createdAt: string
  // ISO timestamp; after this the objects are gone (S3 lifecycle + Mongo TTL)
  // and downloads will fail. The UI disables actions past it.
  expiresAt: string
  files: FileTransferFile[]
  // Set by the desktop uploader when a folder / multi-file selection
  // was packed into a single .zip object: the agent must pull-and-extract it.
  // Single-file uploads leave this undefined.
  archive?: boolean
  archiveEntryCount?: number
}

export type ManagedConnectorId = 'monid' | 'google-meet'

export type ManagedConnectorStatus = 'included' | 'exhausted' | 'not_included' | 'not_configured'

export type ManagedConnectorUsage = {
  period: string
  includedUsd: number
  spentUsd: number
  heldUsd: number
  resetsAt: string
}

export type MeetingMinutesUsage = {
  period: string
  usedMinutes: number
  includedMinutes?: number
  resetsAt: string
}

export type MonidManagedConnectorView = {
  id: 'monid'
  name: string
  status: ManagedConnectorStatus
  usage?: ManagedConnectorUsage
}

export type GoogleMeetManagedConnectorView = {
  id: 'google-meet'
  name: string
  status: ManagedConnectorStatus
  meetingUsage?: MeetingMinutesUsage
}

export type ManagedConnectorView = MonidManagedConnectorView | GoogleMeetManagedConnectorView

export type GoogleMeetCalendarAccountOption = {
  id: string
  login: string
  supportsAutoJoin: boolean
  reconnectRequired: boolean
}

export type GoogleMeetBotOption = {
  sessionId: string
  title: string
  avatar?: string
  avatarBackground?: string
}

export type GoogleMeetAutoJoinState = {
  configured: boolean
  triggersConfigured: boolean
  canManage: boolean
  calendarAccounts: GoogleMeetCalendarAccountOption[]
  bots: GoogleMeetBotOption[]
  enabled: boolean
  botSessionId: string | null
  credentialId: string | null
  triggerId: string | null
  pausedReason: string | null
}

// Aggregated connector inventory returned by GET /teams/:id/connectors — every
// binding the Connectors page shows, in one round trip. Field shapes match the
// corresponding per-provider list endpoints exactly.
export type TeamConnectorsBundle = {
  sharing?: Record<string, { owned: boolean; shared: boolean }>
  // Optional: an older/mismatched backend may omit it, in which case the
  // catalog simply doesn't pre-warn (the backend still enforces on bind).
  aws: AwsAccount[]
  gcp: GcpProject[]
  cloudflare: CloudflareAccount[]
  linode: LinodeAccount[]
  hetzner: HetznerAccount[]
  tencent: TencentAccount[]
  aliyun: AliyunAccount[]
  volcengine: VolcengineAccount[]
  huawei: HuaweiAccount[]
  azure: AzureAccount[]
  vanta: VantaIntegration[]
  secureframe: SecureframeIntegration[]
  sonarqube: SonarqubeIntegration[]
  notion: NotionIntegration[]
  onprem: OnpremCluster[]
  upstash: UpstashAccount[]
  resend: ResendIntegration[]
  trello: TrelloIntegration[]
  instabox?: InstaboxAccount[]
  betterstack: BetterStackIntegration[]
  uptimeKuma: UptimeKumaInstance[]
  tailscale: TailscaleOAuthClient[]
  zeabur: ZeaburProvider[]
  github: GithubInstallation[]
  gitlab: GitlabBinding[]
  grafana: GrafanaInstance[]
  linear: LinearWorkspace[]
  jira: JiraSite[]
  asana: AsanaAccount[]
  sentry: SentryAccount[]
  posthog?: PosthogIntegration[]
  plaud?: PlaudAccount[]
  figma?: FigmaIntegration[]
  supabase?: SupabaseIntegration[]
  vercel?: VercelIntegration[]
  canva?: CanvaIntegration[]
  monid?: MonidIntegration[]
  discord?: DiscordConnection
  slack: {
    installation: SlackInstallation | null
    oauthAvailable: boolean
    // Channel-scoped Slack access: enabled channel mappings, including ones
    // served by other workspaces' installations (grantWorkspaces).
    linkedChannels?: SlackLinkedChannelsSummary
  }
  lark: { installation: LarkInstallation | null }
  managedConnectors?: ManagedConnectorView[]
}

export type MonidIntegration = {
  id: string
  label: string
  vaultOwnerUserId: string
  vaultItemName: string
  createdAt: string
}

export type SlackLinkedChannelsSummary = {
  count: number
  grantWorkspaces: { id: string; name: string | null }[]
}

/** A sign-in provider the backend offers, with the name its button shows. */
export type SocialOption = { provider: SocialProvider; name: string }

export type CredentialSectionProvider =
  | 'aws'
  | 'gcp'
  | 'linode'
  | 'hetzner'
  | 'tencent'
  | 'aliyun'
  | 'volcengine'
  | 'huawei'
  | 'azure'
  | 'onprem-k8s'
  | 'betterstack'
  | 'uptime-kuma'
  | 'linear'
  | 'jira'
  | 'asana'
  | 'trello'
  | 'sentry'
  | 'posthog'
  | 'plaud'
  | 'instabox'
  | 'tailscale'
  | 'zeabur'
  | 'vanta'
  | 'secureframe'
  | 'resend'
  | 'github'
  | 'gitlab'
  | 'grafana'
  | 'sonarqube'
  | 'notion'
  | 'figma'
  | 'supabase'
  | 'vercel'
  | 'canva'
  | 'upstash'
  | 'cloudflare'
  | 'monid'
  | 'device'
  | 'mcp'
