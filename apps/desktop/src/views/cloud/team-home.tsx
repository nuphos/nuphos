import { useEffect, useRef } from 'react'

import { t } from '../../i18n'
import { CONNECTOR_INFO_LABELS } from '../../lib/appRoutes'

import { mcpServerAuthType, mcpServerRowStatus } from '../connector-info/mcpServerStatus'

import { applyFilter } from './shared'
import { TeamHomeBindFlow } from './team-home-bind-flow'
import { buildCloudConnectorRows } from './team-home-rows-cloud'
import { buildDevConnectorRows } from './team-home-rows-dev'
import { buildSaasConnectorRows } from './team-home-rows-saas'
import { IntegrationCatalog } from './team-home-table'

import type { IntegrationPlatformRow } from './team-home-bind'
import type { TeamHomeBindFlowHandle } from './team-home-bind-flow'
import type { TeamHomeViewProps } from './team-home-props'

export function TeamHomeView({
  teamId,
  awsAccounts,
  gcpProjects,
  cloudflareAccounts,
  linodeAccounts,
  hetznerAccounts,
  vantaIntegrations,
  secureframeIntegrations,
  sonarqubeIntegrations,
  notionIntegrations,
  figmaIntegrations,
  supabaseIntegrations,
  vercelIntegrations,
  canvaIntegrations,
  onpremClusters,
  upstashAccounts,
  resendIntegrations,
  monidIntegrations = [],
  trelloIntegrations,
  instaboxAccounts,
  tencentAccounts,
  aliyunAccounts,
  volcengineAccounts,
  huaweiAccounts,
  azureAccounts,
  betterStackIntegrations,
  uptimeKumaInstances,
  tailscaleClients,
  zeaburProviders,
  githubInstallations,
  gitlabBindings,
  grafanaInstances,
  linearWorkspaces,
  jiraSites,
  asanaAccounts,
  sentryAccounts,
  posthogIntegrations,
  plaudAccounts,
  managedConnectors = [],
  mcpServers = [],
  discordConnection,
  slackInstallation,
  larkInstallation,
  slackLinkedChannels,
  loading,
  filter,
  onFilterChange,
  initialPersonalProvider,
  onCount,
  onOpenAgentChat,
  onOpenSettingsSection,
  onOpenConnectorInfo,
  onChanged,
  addIntegrationOpen,
  onAddIntegrationOpenChange,
  slackBindRequested = false,
  onSlackBindHandled,
}: TeamHomeViewProps) {
  const bindFlowRef = useRef<TeamHomeBindFlowHandle>(null)
  // One connection opens its own detail; several, or one without a detail page, open the provider's list.
  const openConnector = (group: IntegrationPlatformRow[]) => {
    const [row] = group

    if (group.length === 1 && row.onAction) {
      row.onAction()

      return
    }
    onOpenConnectorInfo({
      provider: row.provider,
      connectorId: 'all',
      name: CONNECTOR_INFO_LABELS[row.provider],
    })
  }

  const rows: IntegrationPlatformRow[] = [
    ...buildCloudConnectorRows({
      teamId,
      awsAccounts,
      gcpProjects,
      cloudflareAccounts,
      linodeAccounts,
      hetznerAccounts,
      onpremClusters,
      betterStackIntegrations,
      uptimeKumaInstances,
      tailscaleClients,
      zeaburProviders,
      onOpenConnectorInfo,
    }),
    ...buildSaasConnectorRows({
      teamId,
      vantaIntegrations,
      secureframeIntegrations,
      sonarqubeIntegrations,
      notionIntegrations,
      figmaIntegrations,
      supabaseIntegrations,
      vercelIntegrations,
      canvaIntegrations,
      upstashAccounts,
      resendIntegrations,
      monidIntegrations,
      trelloIntegrations,
      instaboxAccounts,
      tencentAccounts,
      aliyunAccounts,
      volcengineAccounts,
      huaweiAccounts,
      azureAccounts,
      onOpenConnectorInfo,
    }),
    ...buildDevConnectorRows({
      teamId,
      githubInstallations,
      gitlabBindings,
      linearWorkspaces,
      jiraSites,
      asanaAccounts,
      sentryAccounts,
      posthogIntegrations,
      plaudAccounts,
      grafanaInstances,
      discordConnection,
      slackInstallation,
      slackLinkedChannels,
      larkInstallation,
      onOpenConnectorInfo,
    }),
    ...mcpServers.map((server) => ({
      key: `mcp:${server.id}`,
      provider: 'mcp' as const,
      account: server.name,
      principal: server.url,
      status: mcpServerRowStatus(server),
      ...(mcpServerAuthType(server) === 'oauth' && server.oauthStatus === 'expired'
        ? { attention: t('Sign-in expired') }
        : {}),
      onAction: () =>
        onOpenConnectorInfo({ provider: 'mcp', connectorId: server.id, name: server.name }),
    })),
    ...managedConnectors
      .filter((item) => item.status === 'included' || item.status === 'exhausted')
      .map((item) => ({
        key: `managed:${item.id}`,
        provider: item.id,
        account: item.name,
        principal: t('Included'),
        status: item.status === 'exhausted' ? t('Monthly limit reached') : t('Included'),
        attention: item.status === 'exhausted' ? t('Monthly limit reached') : undefined,
        limitReached: item.status === 'exhausted',
        onAction: () =>
          onOpenConnectorInfo({ provider: item.id, connectorId: item.id, name: item.name }),
      })),
  ]
  const filtered = applyFilter(
    rows,
    filter,
    (row) => `${row.provider} ${row.account} ${row.principal} ${row.status}`,
  )

  useEffect(() => {
    onCount(filtered.length)
  }, [filtered.length, onCount])

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <IntegrationCatalog
        teamId={teamId}
        rows={rows}
        visibleRows={filtered}
        managedConnectors={managedConnectors}
        githubInstallations={githubInstallations}
        loading={loading}
        filter={filter}
        onFilterChange={onFilterChange}
        initialPersonalProvider={initialPersonalProvider}
        onAdd={(key) => bindFlowRef.current?.openIntegration(key)}
        onOpen={openConnector}
        onOpenSettingsSection={onOpenSettingsSection}
      />
      <TeamHomeBindFlow
        ref={bindFlowRef}
        teamId={teamId}
        onOpenAgentChat={onOpenAgentChat}
        onOpenSettingsSection={onOpenSettingsSection}
        onChanged={onChanged}
        onFocusConnector={onOpenConnectorInfo}
        addIntegrationOpen={addIntegrationOpen}
        onAddIntegrationOpenChange={onAddIntegrationOpenChange}
        slackBindRequested={slackBindRequested}
        onSlackBindHandled={onSlackBindHandled}
      />
    </div>
  )
}
