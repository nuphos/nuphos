import { useQuery } from '@tanstack/react-query'

import { mcpServersQuery } from '../../lib/query/mcp-servers'
import { TeamHomeView } from '../../views/CloudViews'

import type { WorkspaceController } from './useWorkspaceController'
import type { ConnectorDetailRef } from '../../lib/appRoutes'
import type { PersonalCredentialProvider } from '../../types'
import type { ConnectorInfoContext } from '../scopeContent/connectorInfoActions'

const ignoreCount = () => undefined

/** The Connectors dialog's list page: the team's connectors and the catalog. */
export function ConnectorsList({
  ws,
  info,
  filter,
  onFilterChange,
  initialPersonalProvider,
  addIntegrationOpen,
  onAddIntegrationOpenChange,
  slackBindRequested,
  onOpenAgentChat,
  onOpenSettingsSection,
  onOpenConnectorInfo,
}: {
  ws: WorkspaceController
  info: ConnectorInfoContext
  filter: string
  onFilterChange: (filter: string) => void
  initialPersonalProvider?: PersonalCredentialProvider | null
  addIntegrationOpen: boolean
  onAddIntegrationOpenChange: (open: boolean) => void
  slackBindRequested: boolean
  onOpenAgentChat: (prompt: string, options?: { send?: boolean }) => void
  onOpenSettingsSection: (section: string) => void
  onOpenConnectorInfo: (detail: ConnectorDetailRef) => void
}) {
  const { accounts } = info
  const mcpServers = useQuery(mcpServersQuery(info.scope.teamId)).data

  return (
    <TeamHomeView
      teamId={info.scope.teamId}
      awsAccounts={accounts?.aws ?? []}
      gcpProjects={accounts?.gcp ?? []}
      cloudflareAccounts={accounts?.cloudflare ?? []}
      linodeAccounts={accounts?.linode ?? []}
      hetznerAccounts={accounts?.hetzner ?? []}
      vantaIntegrations={accounts?.vanta ?? []}
      secureframeIntegrations={accounts?.secureframe ?? []}
      sonarqubeIntegrations={accounts?.sonarqube ?? []}
      notionIntegrations={accounts?.notion ?? []}
      figmaIntegrations={accounts?.figma ?? []}
      supabaseIntegrations={accounts?.supabase ?? []}
      vercelIntegrations={accounts?.vercel ?? []}
      canvaIntegrations={accounts?.canva ?? []}
      onpremClusters={accounts?.onprem ?? []}
      upstashAccounts={accounts?.upstash ?? []}
      resendIntegrations={accounts?.resend ?? []}
      monidIntegrations={accounts?.monid ?? []}
      trelloIntegrations={accounts?.trello ?? []}
      instaboxAccounts={accounts?.instabox ?? []}
      managedConnectors={accounts?.managedConnectors ?? []}
      tencentAccounts={accounts?.tencent ?? []}
      aliyunAccounts={accounts?.aliyun ?? []}
      volcengineAccounts={accounts?.volcengine ?? []}
      huaweiAccounts={accounts?.huawei ?? []}
      azureAccounts={accounts?.azure ?? []}
      betterStackIntegrations={accounts?.betterstack ?? []}
      uptimeKumaInstances={accounts?.uptimeKuma ?? []}
      tailscaleClients={accounts?.tailscale ?? []}
      zeaburProviders={accounts?.zeabur ?? []}
      githubInstallations={info.githubInstallations}
      gitlabBindings={info.gitlabBindings}
      grafanaInstances={info.grafanaInstances}
      linearWorkspaces={accounts?.linear ?? []}
      jiraSites={accounts?.jira ?? []}
      asanaAccounts={accounts?.asana ?? []}
      sentryAccounts={accounts?.sentry ?? []}
      posthogIntegrations={accounts?.posthog ?? []}
      plaudAccounts={accounts?.plaud ?? []}
      mcpServers={mcpServers}
      discordConnection={accounts?.discordConnection ?? null}
      slackInstallation={accounts?.slackInstallation ?? null}
      slackLinkedChannels={accounts?.slackLinkedChannels ?? null}
      larkInstallation={accounts?.larkInstallation ?? null}
      loading={!accounts}
      filter={filter}
      onFilterChange={onFilterChange}
      initialPersonalProvider={initialPersonalProvider}
      refreshKey={ws.connectorsRefreshKey}
      onCount={ignoreCount}
      onOpenAgentChat={onOpenAgentChat}
      addIntegrationOpen={addIntegrationOpen}
      onAddIntegrationOpenChange={onAddIntegrationOpenChange}
      slackBindRequested={slackBindRequested}
      onSlackBindHandled={ws.handleSlackBindRequested}
      onOpenSettingsSection={onOpenSettingsSection}
      onOpenConnectorInfo={onOpenConnectorInfo}
      onChanged={ws.refreshConnectors}
    />
  )
}
