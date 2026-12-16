import { api } from '../../api'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n/index.ts'
import { DEFAULT_LINEAR_NAV, LINEAR_PAGE_KEY } from '../../lib/linearNav'
import { buildCloudConnectorRows } from '../../views/cloud/team-home-rows-cloud'
import { buildDevConnectorRows } from '../../views/cloud/team-home-rows-dev'
import { buildSaasConnectorRows } from '../../views/cloud/team-home-rows-saas'
import { connectorRowFor } from '../../views/connector-info/connectorRowMatch'
import { DEFAULT_GITLAB_NAV } from '../../views/gitlabNav'

import type { ScopeContentProps } from './context'
import type { ConnectorDetailRef } from '../../lib/appRoutes'
import type { ConnectorInfoAction } from '../../views/connector-info/ConnectorInfoPage'

/** What a connector's detail needs from the workspace: the team's bindings,
 *  and the pages its actions open. */
export type ConnectorInfoContext = Pick<
  ScopeContentProps,
  | 'scope'
  | 'accounts'
  | 'databaseConnections'
  | 'githubInstallations'
  | 'gitlabBindings'
  | 'grafanaInstances'
  | 'onAccountsChanged'
  | 'enterCluster'
  | 'setGithubNav'
  | 'setRepoProvider'
  | 'setGitlabNav'
  | 'setGrafanaInstance'
  | 'setLinearNav'
  | 'onSelectActive'
  | 'onOpenAwsAccountResources'
  | 'onOpenAwsAccountRoles'
  | 'onOpenGcpProjectResources'
  | 'onOpenGcpProjectServiceAccounts'
  | 'onOpenCloudflareAccountResources'
  | 'onOpenCloudflareAccountIam'
  | 'onOpenDatabaseConnectionOverview'
  | 'onOpenDatabaseConnection'
  | 'onOpenAzureSubscriptionApps'
  | 'onOpenLinodeAccount'
  | 'onOpenHetznerAccount'
  | 'onOpenTencentAccount'
  | 'onOpenAliyunAccount'
  | 'onOpenVolcengineAccount'
  | 'onOpenBetterStackIntegration'
  | 'onOpenUptimeKumaInstance'
  | 'onOpenTailscaleClient'
  | 'onOpenZeaburProvider'
> & { connectorDetail: ConnectorDetailRef | null }

const primary = (label: string, onOpen: () => void): ConnectorInfoAction => ({
  label,
  onOpen,
  kind: 'primary',
})

const secondary = (label: string, onOpen: () => void): ConnectorInfoAction => ({
  label,
  onOpen,
})

export function connectorInfoActions(
  ctx: ConnectorInfoContext,
  connectorId: string,
): ConnectorInfoAction[] {
  const { connectorDetail, scope } = ctx

  if (!connectorDetail || scope.kind !== 'team') return []

  switch (connectorDetail.provider) {
    case 'aws':
      return [
        primary(t('View resources'), () => ctx.onOpenAwsAccountResources(connectorId)),
        secondary(t('Access settings'), () => ctx.onOpenAwsAccountRoles(connectorId)),
      ]
    case 'gcp':
      return [
        primary(t('View resources'), () => ctx.onOpenGcpProjectResources(connectorId)),
        secondary(t('Access settings'), () => ctx.onOpenGcpProjectServiceAccounts(connectorId)),
      ]
    case 'cloudflare':
      return [
        primary(t('View resources'), () => ctx.onOpenCloudflareAccountResources(connectorId)),
        secondary(t('Access settings'), () => ctx.onOpenCloudflareAccountIam(connectorId)),
      ]
    case 'mongodb':
      return [
        primary(t('View resources'), () => ctx.onOpenDatabaseConnectionOverview(connectorId)),
        secondary(t('Access settings'), () => ctx.onOpenDatabaseConnection(connectorId)),
      ]
    case 'onprem-k8s': {
      const cluster = ctx.accounts?.onprem.find((item) => item.id === connectorId)

      if (!cluster?.hasCredential) return []

      return [
        primary(t('View resources'), () =>
          ctx.enterCluster({
            teamId: scope.teamId,
            parentKind: 'onprem-cluster',
            parentId: cluster.id,
            cluster,
          }),
        ),
      ]
    }
    case 'azure':
      return [secondary(t('Access settings'), () => ctx.onOpenAzureSubscriptionApps(connectorId))]
    case 'discord':
      // Linking is the one thing a member must do here before the bot acts for them.
      if (ctx.accounts?.discordConnection?.linkedDiscordUserId !== null) return []

      return [
        primary(t('Link Discord account'), () => {
          void api
            .atlasStartDiscordLink(scope.teamId)
            .then(ctx.onAccountsChanged)
            .catch((err: unknown) => toast.apiError(t('Could not link Discord account'), err))
        }),
      ]
    case 'linode':
      return [primary(t('View resources'), () => ctx.onOpenLinodeAccount(connectorId))]
    case 'hetzner':
      return [primary(t('View resources'), () => ctx.onOpenHetznerAccount(connectorId))]
    case 'tencent':
      return [primary(t('View resources'), () => ctx.onOpenTencentAccount(connectorId))]
    case 'aliyun':
      return [primary(t('View resources'), () => ctx.onOpenAliyunAccount(connectorId))]
    case 'volcengine':
      return [primary(t('View resources'), () => ctx.onOpenVolcengineAccount(connectorId))]
    case 'betterstack':
      return [primary(t('View monitors'), () => ctx.onOpenBetterStackIntegration(connectorId))]
    case 'uptime-kuma':
      return [primary(t('View monitors'), () => ctx.onOpenUptimeKumaInstance(connectorId))]
    case 'tailscale':
      return [primary(t('View devices'), () => ctx.onOpenTailscaleClient(connectorId))]
    case 'zeabur':
      return [primary(t('View projects'), () => ctx.onOpenZeaburProvider(connectorId))]
    case 'github': {
      const installation = ctx.githubInstallations.find(
        (item) => String(item.installationId) === connectorId,
      )

      if (!installation) return []

      return [
        primary(t('View repositories'), () => {
          ctx.setGithubNav({ view: 'repos', installation })
          ctx.setRepoProvider('github')
          ctx.onSelectActive('team.repository')
        }),
      ]
    }
    case 'gitlab': {
      const binding = ctx.gitlabBindings.find((item) => item.id === connectorId)

      return [
        primary(t('View projects'), () => {
          ctx.setRepoProvider('gitlab')
          ctx.setGitlabNav(binding ? { view: 'projects', binding } : DEFAULT_GITLAB_NAV)
          ctx.onSelectActive('team.repository')
        }),
      ]
    }
    case 'grafana': {
      const instance = ctx.grafanaInstances.find((item) => item.id === connectorId)

      if (!instance) return []

      return [
        primary(t('View dashboards'), () => {
          ctx.setGrafanaInstance({
            id: instance.id,
            name: instance.name,
            url: instance.grafanaUrl,
          })
          ctx.onSelectActive('observability.dashboards')
        }),
      ]
    }
    case 'linear':
      return [
        primary(t('View teams'), () => {
          ctx.setLinearNav(DEFAULT_LINEAR_NAV)
          ctx.onSelectActive(LINEAR_PAGE_KEY)
        }),
      ]
    case 'huawei':
    case 'notion':
    case 'figma':
    case 'supabase':
    case 'vercel':
    case 'canva':
    case 'upstash':
    case 'trello':
    case 'resend':
    case 'instabox':
    case 'jira':
    case 'asana':
    case 'sentry':
    case 'posthog':
    case 'plaud':
    case 'monid':
    case 'vanta':
    case 'secureframe':
    case 'sonarqube':
    case 'slack':
    case 'lark':
    case 'mcp':
    default:
      return []
  }
}

/** The connector-list row for one connection of the open detail page. */
function connectorInfoRow(ctx: ConnectorInfoContext, connectorId: string) {
  const { accounts, connectorDetail, databaseConnections, scope } = ctx

  if (!accounts || !connectorDetail || scope.kind !== 'team') return

  const ignoreOpen = () => {}
  const rows = [
    ...buildCloudConnectorRows({
      teamId: scope.teamId,
      awsAccounts: accounts.aws,
      gcpProjects: accounts.gcp,
      cloudflareAccounts: accounts.cloudflare,
      linodeAccounts: accounts.linode,
      hetznerAccounts: accounts.hetzner,
      onpremClusters: accounts.onprem,
      betterStackIntegrations: accounts.betterstack,
      databaseConnections: databaseConnections ?? [],
      uptimeKumaInstances: accounts.uptimeKuma,
      tailscaleClients: accounts.tailscale,
      zeaburProviders: accounts.zeabur,
      onOpenConnectorInfo: ignoreOpen,
    }),
    ...buildSaasConnectorRows({
      teamId: scope.teamId,
      vantaIntegrations: accounts.vanta,
      secureframeIntegrations: accounts.secureframe,
      sonarqubeIntegrations: accounts.sonarqube,
      notionIntegrations: accounts.notion,
      figmaIntegrations: accounts.figma,
      supabaseIntegrations: accounts.supabase,
      vercelIntegrations: accounts.vercel,
      canvaIntegrations: accounts.canva,
      upstashAccounts: accounts.upstash,
      resendIntegrations: accounts.resend,
      monidIntegrations: accounts.monid ?? [],
      trelloIntegrations: accounts.trello,
      instaboxAccounts: accounts.instabox,
      tencentAccounts: accounts.tencent,
      aliyunAccounts: accounts.aliyun,
      volcengineAccounts: accounts.volcengine,
      huaweiAccounts: accounts.huawei,
      azureAccounts: accounts.azure,
      onOpenConnectorInfo: ignoreOpen,
    }),
    ...buildDevConnectorRows({
      teamId: scope.teamId,
      githubInstallations: ctx.githubInstallations,
      gitlabBindings: ctx.gitlabBindings,
      linearWorkspaces: accounts.linear,
      jiraSites: accounts.jira,
      asanaAccounts: accounts.asana,
      sentryAccounts: accounts.sentry,
      posthogIntegrations: accounts.posthog,
      plaudAccounts: accounts.plaud,
      grafanaInstances: ctx.grafanaInstances,
      discordConnection: accounts.discordConnection,
      slackInstallation: accounts.slackInstallation,
      slackLinkedChannels: accounts.slackLinkedChannels,
      larkInstallation: accounts.larkInstallation,
      onOpenConnectorInfo: ignoreOpen,
    }),
  ]

  return connectorRowFor(rows, connectorDetail.provider, connectorId)
}

export function connectorInfoDisconnectAction(
  ctx: ConnectorInfoContext,
  connectorId: string,
): (() => Promise<void>) | undefined {
  return connectorInfoRow(ctx, connectorId)?.onDelete
}

/** What the connection needs before it works again, or undefined when it is healthy. */
export function connectorInfoAttention(
  ctx: ConnectorInfoContext,
  connectorId: string,
): string | undefined {
  return connectorInfoRow(ctx, connectorId)?.attention
}
