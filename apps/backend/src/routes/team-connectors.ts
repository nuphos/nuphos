import { Hono } from 'hono'

import { visibleBindings } from '@/lib/byos/access'
import { syncZeaburProviderBindings } from '@/lib/byos/account'
import { connectorSharing } from '@/lib/byos/connector-sharing'
import { getDiscordConnection } from '@/lib/discord/connection'
import { getLarkBindingForTeam, publicLarkInstallationView } from '@/lib/lark/installations'
import { teamManagedConnectors } from '@/lib/managed-connectors'
import { parseObjectId } from '@/lib/objectid'
import { logError } from '@/lib/observability'
import { listSlackChannelMappings } from '@/lib/slack/agent-bot'
import { getSlackBindingForTeam, publicSlackInstallationView } from '@/lib/slack/installations'
import { summarizeSlackLinkedChannels } from '@/lib/slack/linked-channels'
import { isSlackOAuthConfigured } from '@/lib/slack/oauth'
import { teamByosBindings } from '@/models'
import { aliyunAccountsView } from '@/routes/aliyun-accounts'
import { publicView as asanaAccountView } from '@/routes/asana-accounts'
import { awsAccountsView } from '@/routes/aws-accounts'
import { azureAccountsView } from '@/routes/azure-accounts'
import { publicView as betterStackIntegrationView } from '@/routes/betterstack-integrations'
import { publicView as canvaIntegrationView } from '@/routes/canva-integrations'
import { publicView as cloudflareAccountView } from '@/routes/cloudflare-accounts'
import { publicView as figmaIntegrationView } from '@/routes/figma-integrations'
import { gcpProjectsView } from '@/routes/gcp-projects'
import { publicView as githubInstallationView } from '@/routes/github-installations'
import { publicView as gitlabBindingView } from '@/routes/gitlab-bindings'
import { publicView as grafanaInstanceView } from '@/routes/grafana-instances'
import { publicView as hetznerAccountView } from '@/routes/hetzner-accounts'
import { huaweiAccountsView } from '@/routes/huawei-accounts'
import { publicView as instaboxAccountView } from '@/routes/instabox-accounts'
import { publicView as jiraSiteView } from '@/routes/jira-sites'
import { publicView as linearWorkspaceView } from '@/routes/linear-workspaces'
import { publicView as linodeAccountView } from '@/routes/linode-accounts'
import { publicView as monidIntegrationView } from '@/routes/monid-integrations'
import { publicView as notionIntegrationView } from '@/routes/notion-integrations'
import { publicView as onpremClusterView } from '@/routes/onprem-clusters/shared'
import { publicView as plaudAccountView } from '@/routes/plaud-accounts'
import { posthogPublicView } from '@/routes/posthog-integrations'
import { createRouter } from '@/routes/registry/router'
import { publicView as resendIntegrationView } from '@/routes/resend-integrations'
import { publicView as secureframeIntegrationView } from '@/routes/secureframe-integrations'
import { publicView as sentryAccountView } from '@/routes/sentry-accounts'
import { sonarqubePublicView } from '@/routes/sonarqube-integrations'
import { publicView as supabaseIntegrationView } from '@/routes/supabase-integrations'
import { publicView as tailscaleClientView } from '@/routes/tailscale-clients'
import { tencentAccountsView } from '@/routes/tencent-accounts'
import { publicView as trelloIntegrationView } from '@/routes/trello-integrations'
import { publicView as upstashAccountView } from '@/routes/upstash-accounts'
import { uptimeKumaInstancesView } from '@/routes/uptime-kuma-instances'
import { publicView as vantaIntegrationView } from '@/routes/vanta-integrations'
import { publicView as vercelIntegrationView } from '@/routes/vercel-integrations'
import { volcengineAccountsView } from '@/routes/volcengine-accounts'
import { publicView as zeaburProviderView } from '@/routes/zeabur-providers'

import type { TeamAuthVariables } from '@/middleware/auth'

const router = createRouter(
  '/teams/:teamId/connectors',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// One malformed binding (e.g. a document written before its connector's schema
// changed) must not fail the whole connectors listing.
export function connectorViews<T, V>(
  connector: string,
  items: T[] | undefined,
  view: (item: T) => V,
): V[] {
  return (items ?? []).flatMap((item) => {
    try {
      return [view(item)]
    } catch (error) {
      logError('connectors.view_failed', error, { connector })

      return []
    }
  })
}

// Zeabur identities are refreshed opportunistically on list; keep the same
// throttle as the dedicated /zeabur-providers route.
const ZEABUR_IDENTITY_SYNC_INTERVAL_MS = 5 * 60 * 1000

// Aggregated connector inventory: everything the Connectors page shows, in one
// round trip. Each field carries exactly the same shape (and member-visibility
// rules) as the corresponding per-provider list endpoint — the mapping is the
// same shared code, so the two can't drift.
router.handle('teams.connectors.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const userId = c.get('userId')
  const teamRole = c.get('teamRole')

  const doc = await teamByosBindings().findOne({ _id: teamId })
  const [
    aws,
    gcp,
    zeaburBindings,
    slackBinding,
    slackMappings,
    larkBinding,
    discord,
    managedConnectors,
  ] = await Promise.all([
    awsAccountsView(doc?.awsRoles, userId, teamRole),
    gcpProjectsView(doc?.gcpServiceAccounts, userId, teamRole, teamId.toHexString()),
    syncZeaburProviderBindings(teamId, {
      minIntervalMs: ZEABUR_IDENTITY_SYNC_INTERVAL_MS,
      fallbackOnError: true,
    }),
    getSlackBindingForTeam(teamId),
    listSlackChannelMappings(teamId.toHexString()),
    getLarkBindingForTeam(teamId),
    getDiscordConnection(teamId.toHexString(), userId),
    teamManagedConnectors(teamId.toHexString()),
  ])

  // A team without its own installation can still have Slack through channel
  // mappings served by other workspaces' installations — surface that so the
  // connectors page doesn't render such teams as Slack-less.
  const slackLinkedChannels = await summarizeSlackLinkedChannels(slackMappings, slackBinding)

  return c.json({
    sharing: connectorSharing(doc, userId, teamRole),
    aws,
    gcp,
    cloudflare: connectorViews(
      'cloudflare',
      visibleBindings(doc?.cloudflareAccounts, userId),
      cloudflareAccountView,
    ),
    linode: connectorViews(
      'linode',
      visibleBindings(doc?.linodeAccounts, userId),
      linodeAccountView,
    ),
    hetzner: connectorViews(
      'hetzner',
      visibleBindings(doc?.hetznerAccounts, userId),
      hetznerAccountView,
    ),
    tencent: tencentAccountsView(doc?.tencentAccounts, userId, teamRole),
    aliyun: aliyunAccountsView(doc?.aliyunAccounts, userId, teamRole),
    volcengine: volcengineAccountsView(doc?.volcengineAccounts, userId, teamRole),
    azure: azureAccountsView(doc?.azureAccounts, userId, teamRole),
    huawei: huaweiAccountsView(doc?.huaweiAccounts, userId, teamRole),
    vanta: connectorViews(
      'vanta',
      visibleBindings(doc?.vantaIntegrations, userId),
      vantaIntegrationView,
    ),
    secureframe: connectorViews(
      'secureframe',
      visibleBindings(doc?.secureframeIntegrations, userId),
      secureframeIntegrationView,
    ),
    sonarqube: connectorViews(
      'sonarqube',
      visibleBindings(doc?.sonarqubeIntegrations, userId),
      (b) => sonarqubePublicView(b, c),
    ),
    notion: connectorViews(
      'notion',
      visibleBindings(doc?.notionIntegrations, userId),
      notionIntegrationView,
    ),
    onprem: connectorViews(
      'onprem',
      visibleBindings(doc?.onpremClusters, userId),
      onpremClusterView,
    ),
    upstash: connectorViews(
      'upstash',
      visibleBindings(doc?.upstashAccounts, userId),
      upstashAccountView,
    ),
    figma: connectorViews(
      'figma',
      visibleBindings(doc?.figmaIntegrations, userId),
      figmaIntegrationView,
    ),
    supabase: connectorViews(
      'supabase',
      visibleBindings(doc?.supabaseIntegrations, userId),
      supabaseIntegrationView,
    ),
    vercel: connectorViews(
      'vercel',
      visibleBindings(doc?.vercelIntegrations, userId),
      vercelIntegrationView,
    ),
    canva: connectorViews(
      'canva',
      visibleBindings(doc?.canvaIntegrations, userId),
      canvaIntegrationView,
    ),
    resend: connectorViews(
      'resend',
      visibleBindings(doc?.resendIntegrations, userId),
      resendIntegrationView,
    ),
    monid: connectorViews(
      'monid',
      visibleBindings(doc?.monidIntegrations, userId),
      monidIntegrationView,
    ),
    trello: connectorViews(
      'trello',
      visibleBindings(doc?.trelloIntegrations, userId),
      trelloIntegrationView,
    ),
    posthog: connectorViews(
      'posthog',
      visibleBindings(doc?.posthogIntegrations, userId),
      posthogPublicView,
    ),
    plaud: connectorViews('plaud', visibleBindings(doc?.plaudAccounts, userId), plaudAccountView),
    instabox: connectorViews('instabox', doc?.instaboxAccounts, instaboxAccountView),
    betterstack: connectorViews(
      'betterstack',
      visibleBindings(doc?.betterStackIntegrations, userId),
      betterStackIntegrationView,
    ),
    uptimeKuma: uptimeKumaInstancesView(doc?.uptimeKumaInstances, c),
    tailscale: connectorViews(
      'tailscale',
      visibleBindings(doc?.tailscaleClients, userId),
      tailscaleClientView,
    ),
    zeabur: zeaburBindings.flatMap(zeaburProviderView),
    github: connectorViews(
      'github',
      visibleBindings(doc?.githubInstallations, userId),
      githubInstallationView,
    ),
    gitlab: connectorViews(
      'gitlab',
      visibleBindings(doc?.gitlabAccounts, userId),
      gitlabBindingView,
    ),
    grafana: connectorViews('grafana', visibleBindings(doc?.grafanaInstances, userId), (b) =>
      grafanaInstanceView(b, c),
    ),
    linear: connectorViews(
      'linear',
      visibleBindings(doc?.linearWorkspaces, userId),
      linearWorkspaceView,
    ),
    jira: connectorViews('jira', visibleBindings(doc?.jiraSites, userId), jiraSiteView),
    asana: connectorViews('asana', visibleBindings(doc?.asanaAccounts, userId), asanaAccountView),
    sentry: connectorViews(
      'sentry',
      visibleBindings(doc?.sentryAccounts, userId),
      sentryAccountView,
    ),
    discord,
    slack: {
      installation: slackBinding ? publicSlackInstallationView(slackBinding) : null,
      oauthAvailable: isSlackOAuthConfigured(),
      linkedChannels: slackLinkedChannels,
    },
    lark: {
      installation: larkBinding ? publicLarkInstallationView(larkBinding) : null,
    },
    managedConnectors,
  })
})

export const teamConnectorsRoutes = router.mount()
