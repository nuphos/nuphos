import { Hono } from 'hono'
import { z } from 'zod'

import { getAgentStats, isTimeZone } from '@/lib/agent/agent-stats'
import { boxUsageView } from '@/lib/agent/devices/box-instabox-limit'
import { listBoxUsageHistory } from '@/lib/agent/devices/box-usage-history'
import { entityRef, resolveEntityRefs } from '@/lib/agent/entity-refs'
import { ACTIVITY_RANGES, getTeamActivity, withOwnTitles } from '@/lib/agent/team-activity'
import { usageNames } from '@/lib/agent/usage-names'
import { USAGE_BUCKETS, USAGE_DIMENSIONS, queryTeamUsage } from '@/lib/agent/usage-query'
import { getTeamUsageSeries } from '@/lib/agent/usage-summary'
import { QUOTA_HISTORY_RANGES } from '@/lib/claude-code-preview/runtime-quota-history'
import { zv } from '@/lib/validate'
import { requireTeamMember } from '@/middleware/auth'
import { teamAgentRemindersRoutes } from '@/routes/agent-reminders'
import { teamAgentTriggersRoutes } from '@/routes/agent-triggers'
import { aliyunAccountsRoutes } from '@/routes/aliyun-accounts'
import { architectureDiagramsRoutes } from '@/routes/architecture-diagrams'
import { asanaAccountsRoutes } from '@/routes/asana-accounts'
import { awsAccountsRoutes } from '@/routes/aws-accounts'
import { azureAccountsRoutes } from '@/routes/azure-accounts'
import { betterStackIntegrationsRoutes } from '@/routes/betterstack-integrations'
import { boardFoldersRoutes } from '@/routes/board-folders'
import { boardsRoutes } from '@/routes/boards'
import { cloudflareAccountsRoutes } from '@/routes/cloudflare-accounts'
import { teamClusters } from '@/routes/clusters'
import { connectorOAuthRoutes } from '@/routes/connector-oauth'
import { costDashboardsRoutes, nuphosDashboardsRoutes } from '@/routes/dashboards'
import { databaseConnectionsRoutes } from '@/routes/database-connections'
import { designsRoutes } from '@/routes/designs'
import { discordAgentRoutes } from '@/routes/discord-agent'
import { discordInstallationsRoutes } from '@/routes/discord-installations'
import { fileTransfersRoutes } from '@/routes/file-transfers'
import { gcpProjectsRoutes } from '@/routes/gcp-projects'
import { githubInstallationsRoutes } from '@/routes/github-installations'
import { gitlabBindingsRoutes } from '@/routes/gitlab-bindings'
import { googleOAuthClientRoutes } from '@/routes/google-oauth-client'
import { grafanaInstancesRoutes } from '@/routes/grafana-instances'
import { hetznerAccountsRoutes } from '@/routes/hetzner-accounts'
import { homeLayoutRoutes } from '@/routes/home-layout'
import { huaweiAccountsRoutes } from '@/routes/huawei-accounts'
import { instaboxAccountsRoutes } from '@/routes/instabox-accounts'
import { instructionsRoutes } from '@/routes/instructions'
import { jiraSitesRoutes } from '@/routes/jira-sites'
import { knowledgeRoutes } from '@/routes/knowledge'
import { larkInstallationsRoutes } from '@/routes/lark-installations'
import { linearWorkspacesRoutes } from '@/routes/linear-workspaces'
import { linodeAccountsRoutes } from '@/routes/linode-accounts'
import { monidRoutes } from '@/routes/monid'
import { monitoringRoutes } from '@/routes/monitoring'
import { onpremClustersRoutes } from '@/routes/onprem-clusters'
import { permissionGrantProposalsRoutes } from '@/routes/permission-grant-proposals'
import {
  composioRoutes,
  personalCredentialTokenRoutes,
} from '@/routes/personal-credential-handouts'
import { plaudAccountsRoutes } from '@/routes/plaud-accounts'
import { posthogIntegrationsRoutes } from '@/routes/posthog-integrations'
import { createRouter } from '@/routes/registry/router'
import { runtimeFallbackRoutes } from '@/routes/runtime-fallback'
import { secureframeIntegrationsRoutes } from '@/routes/secureframe-integrations'
import { sentryAccountsRoutes } from '@/routes/sentry-accounts'
import { sidebarFavoritesRoutes } from '@/routes/sidebar-favorites'
import { teamSlackMappings } from '@/routes/slack/mappings'
import { slackInstallationsRoutes } from '@/routes/slack-installations'
import { sonarqubeIntegrationsRoutes } from '@/routes/sonarqube-integrations'
import { tailscaleClientsRoutes } from '@/routes/tailscale-clients'
import { teamConnectorsRoutes } from '@/routes/team-connectors'
import { teamMeetingsRoutes } from '@/routes/team-meetings'
import { registerTeamRemoteEndpointRoutes } from '@/routes/team-remote-endpoints'
import { teamSkillsRoutes } from '@/routes/team-skills'
import { registerAgentRuntimeRoutes } from '@/routes/teams/agent-runtimes'
import { registerTeamComputerRoutes } from '@/routes/teams/computers'
import {
  dispatchConversationTeamApi,
  requireUserOrConversationAuth,
} from '@/routes/teams/conversation-auth'
import { registerTeamEncryptionRoutes } from '@/routes/teams/encryption'
import { registerTeamInvitationRoutes } from '@/routes/teams/invitations'
import { registerAgentMemoryRoute } from '@/routes/teams/agent-memory'
import { registerTeamManagementRoutes } from '@/routes/teams/management'
import { registerTeamMigrationRoutes } from '@/routes/teams/migration'
import { registerTeamImportRoutes } from '@/routes/teams/migration-import'
import { registerTeamsRootRoutes } from '@/routes/teams/root'
import { registerTokenConnectorRoutes } from '@/routes/teams/token-connector-routes'
import { telegramInstallationsRoutes } from '@/routes/telegram-installations'
import { tencentAccountsRoutes } from '@/routes/tencent-accounts'
import { trelloIntegrationsRoutes } from '@/routes/trello-integrations'
import { uptimeKumaInstancesRoutes } from '@/routes/uptime-kuma-instances'
import { vantaIntegrationsRoutes } from '@/routes/vanta-integrations'
import { voiceCallsRoutes, voiceUsageRoutes } from '@/routes/voice-calls'
import { voiceTranscriptionsRoutes } from '@/routes/voice-transcriptions'
import { volcengineAccountsRoutes } from '@/routes/volcengine-accounts'
import { zeaburProvidersRoutes } from '@/routes/zeabur-providers'

import { teamAgentChanges } from './teams/agent-changes'
import { registerRuntimeLoginRoutes } from './teams/runtime-login'
import { registerSignInRequestRoutes } from './teams/sign-in-requests'
import { registerVaultTeamKeyRoutes } from './teams/vault-team-key'

import type { UsageDimension } from '@/lib/agent/usage-query'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { ConversationTeamAuthVariables } from '@/routes/teams/conversation-auth'

export const teamsRoutes = new Hono<{ Variables: ConversationTeamAuthVariables }>()
teamsRoutes.use('*', requireUserOrConversationAuth)

registerTeamsRootRoutes(teamsRoutes)
registerTeamImportRoutes(teamsRoutes)

const activityQuerySchema = z.object({
  range: z.enum(Object.keys(ACTIVITY_RANGES) as [keyof typeof ACTIVITY_RANGES]).default('7d'),
})

const statsQuerySchema = activityQuerySchema.extend({
  scope: z.enum(['me', 'team']).default('me'),
  // Days and hours are the viewer's own, so a streak ends at their midnight.
  timeZone: z.string().max(64).refine(isTimeZone, 'Unknown time zone').default('UTC'),
})

// `a,b` lists: the dimensions to group by, and each dimension's allowed values.
const csv = z
  .string()
  .max(4000)
  .transform((value) => value.split(',').filter(Boolean))
const usageQuerySchema = z
  .object({
    from: z.coerce.date(),
    to: z.coerce.date(),
    bucket: z.enum(USAGE_BUCKETS).optional(),
    timeZone: z.string().max(64).refine(isTimeZone, 'Unknown time zone').optional(),
    groupBy: csv.pipe(z.array(z.enum(USAGE_DIMENSIONS)).max(3)).default(''),
    ...Object.fromEntries(USAGE_DIMENSIONS.map((dimension) => [dimension, csv.optional()])),
  })
  .refine(({ from, to }) => from < to && to.getTime() - from.getTime() <= 400 * 86_400_000, {
    message: 'The range must run forward and span at most 400 days',
  })

const teamScoped = new Hono<{
  Variables: TeamAuthVariables & ConversationTeamAuthVariables
}>()

teamScoped.use('*', requireTeamMember())
teamScoped.use('*', dispatchConversationTeamApi)

registerTeamManagementRoutes(teamScoped)
registerAgentMemoryRoute(teamScoped)
registerTeamMigrationRoutes(teamScoped)
registerTeamInvitationRoutes(teamScoped)
registerTeamComputerRoutes(teamScoped)
registerAgentRuntimeRoutes(teamScoped)
registerRuntimeLoginRoutes(teamScoped)
registerSignInRequestRoutes(teamScoped)
registerVaultTeamKeyRoutes(teamScoped)
registerTeamEncryptionRoutes(teamScoped)

const router = createRouter('/teams/:teamId', teamScoped)

// `/billing/usage` is read-only compatibility for dashboard scripts and older desktop clients.
for (const id of ['teams.usage.list', 'teams.billing.usage.list'] as const) {
  router.handle(id, async (c) =>
    c.json(
      await getTeamUsageSeries(c.get('teamId'), {
        userId: c.get('userId'),
        teamRole: c.get('teamRole'),
      }),
    ),
  )
}
router.handle('teams.agentChanges.list', teamAgentChanges)
// Every member sees the whole team's activity and stats; only an administrator
// sees the titles of other members' sessions.
router.handle('teams.agentActivity.list', zv('query', activityQuerySchema), async (c) => {
  const activity = await getTeamActivity(c.get('teamId'), c.req.valid('query').range)

  return c.json(
    c.get('teamRole') === 'ADMINISTRATOR' ? activity : withOwnTitles(activity, c.get('userId')),
  )
})
router.handle('teams.agentStats.list', zv('query', statsQuerySchema), async (c) =>
  c.json(
    await getAgentStats(c.get('teamId'), { viewerId: c.get('userId'), ...c.req.valid('query') }),
  ),
)
// The team's token usage, grouped and filtered by any dimension; names follow the viewer's role.
router.handle('teams.usage.query.list', zv('query', usageQuerySchema), async (c) => {
  const { from, to, bucket, timeZone, groupBy, ...rest } = c.req.valid('query')
  // The schema spreads the dimension lists in, so their keys are lost to the type.
  const lists: Partial<Record<UsageDimension, string[]>> = rest
  const filters = Object.fromEntries(
    USAGE_DIMENSIONS.flatMap((dimension) => {
      const values = lists[dimension]

      return values?.length ? [[dimension, values]] : []
    }),
  )

  const viewer = { userId: c.get('userId'), teamRole: c.get('teamRole') }
  const query = { from, to, bucket, timeZone, groupBy, filters, viewerId: viewer.userId }
  const rows = await queryTeamUsage(c.get('teamId'), query)

  return c.json({ rows, names: await usageNames(c.get('teamId'), viewer, groupBy, rows) })
})
// The team's vCPU limit and use for computers from Nuphos. Older clients ask under `/box-usage`.
for (const area of ['teams.computerUsage', 'teams.boxUsage'] as const) {
  router.handle(`${area}.list`, async (c) => c.json(await boxUsageView(c.get('teamId'))))
  router.handle(
    `${area}.history.list`,
    zv(
      'query',
      z.object({
        range: z
          .enum(Object.keys(QUOTA_HISTORY_RANGES) as [keyof typeof QUOTA_HISTORY_RANGES])
          .default('1d'),
      }),
    ),
    async (c) => c.json(await listBoxUsageHistory(c.get('teamId'), c.req.valid('query').range)),
  )
}
// What the objects a message points to are now, for the viewer (#6602).
router.handle(
  'teams.entityRefs.resolve.create',
  zv('json', z.object({ refs: z.array(entityRef).max(50) }).strict()),
  async (c) =>
    c.json({
      refs: await resolveEntityRefs(c.req.valid('json').refs, {
        userId: c.get('userId'),
        teamId: c.get('teamId'),
      }),
    }),
)
teamScoped.route('/favorites', sidebarFavoritesRoutes)
teamScoped.route('/home-layout', homeLayoutRoutes)
teamScoped.route('/runtime-fallbacks', runtimeFallbackRoutes)
teamScoped.route('/instructions', instructionsRoutes)
teamScoped.route('/voice-transcriptions', voiceTranscriptionsRoutes)
teamScoped.route('/voice-calls', voiceCallsRoutes)
teamScoped.route('/voice-usage', voiceUsageRoutes)

teamScoped.route('/clusters', teamClusters)
teamScoped.route('/aws-accounts', awsAccountsRoutes)
teamScoped.route('/permission-grant-proposals', permissionGrantProposalsRoutes)
teamScoped.route('/gcp-projects', gcpProjectsRoutes)
teamScoped.route('/tencent-accounts', tencentAccountsRoutes)
teamScoped.route('/aliyun-accounts', aliyunAccountsRoutes)
teamScoped.route('/volcengine-accounts', volcengineAccountsRoutes)
teamScoped.route('/azure-accounts', azureAccountsRoutes)
teamScoped.route('/huawei-accounts', huaweiAccountsRoutes)
teamScoped.route('/grafana-instances', grafanaInstancesRoutes)
registerTeamRemoteEndpointRoutes(teamScoped)
teamScoped.route('/architecture-diagrams', architectureDiagramsRoutes)
teamScoped.route('/designs', designsRoutes)
teamScoped.route('/board-folders', boardFoldersRoutes)
teamScoped.route('/boards', boardsRoutes)
teamScoped.route('/dashboards', nuphosDashboardsRoutes)
// Alias for desktop builds that predate the Dashboards rename.
teamScoped.route('/cost-dashboards', costDashboardsRoutes)
teamScoped.route('/agent-triggers', teamAgentTriggersRoutes)
teamScoped.route('/agent-reminders', teamAgentRemindersRoutes)
teamScoped.route('/knowledge', knowledgeRoutes)
teamScoped.route('/monid', monidRoutes)
teamScoped.route('/meetings', teamMeetingsRoutes)
teamScoped.route('/github-installations', githubInstallationsRoutes)
teamScoped.route('/gitlab-bindings', gitlabBindingsRoutes)
teamScoped.route('/cloudflare-accounts', cloudflareAccountsRoutes)
teamScoped.route('/linode-accounts', linodeAccountsRoutes)
teamScoped.route('/onprem-clusters', onpremClustersRoutes)
teamScoped.route('/hetzner-accounts', hetznerAccountsRoutes)
teamScoped.route('/betterstack-integrations', betterStackIntegrationsRoutes)
teamScoped.route('/uptime-kuma-instances', uptimeKumaInstancesRoutes)
teamScoped.route('/linear-workspaces', linearWorkspacesRoutes)
teamScoped.route('/jira-sites', jiraSitesRoutes)
teamScoped.route('/asana-accounts', asanaAccountsRoutes)
teamScoped.route('/sentry-accounts', sentryAccountsRoutes)
teamScoped.route('/slack-installations', slackInstallationsRoutes)
teamScoped.route('/slack', teamSlackMappings)
teamScoped.route('/discord-installations', discordInstallationsRoutes)
teamScoped.route('/discord', discordAgentRoutes)
teamScoped.route('/lark-installations', larkInstallationsRoutes)
teamScoped.route('/telegram', telegramInstallationsRoutes)
teamScoped.route('/tailscale-clients', tailscaleClientsRoutes)
teamScoped.route('/zeabur-providers', zeaburProvidersRoutes)
teamScoped.route('/vanta-integrations', vantaIntegrationsRoutes)
teamScoped.route('/secureframe-integrations', secureframeIntegrationsRoutes)
teamScoped.route('/sonarqube-integrations', sonarqubeIntegrationsRoutes)
registerTokenConnectorRoutes(teamScoped)
teamScoped.route('/trello-integrations', trelloIntegrationsRoutes)
teamScoped.route('/instabox-accounts', instaboxAccountsRoutes)
teamScoped.route('/posthog-integrations', posthogIntegrationsRoutes)
teamScoped.route('/plaud-accounts', plaudAccountsRoutes)
teamScoped.route('/personal-credentials', personalCredentialTokenRoutes)
teamScoped.route('/composio', composioRoutes)
teamScoped.route('/google-oauth-client', googleOAuthClientRoutes)
teamScoped.route('/connectors', teamConnectorsRoutes)
teamScoped.route('/connector-oauth', connectorOAuthRoutes)
teamScoped.route('/monitoring', monitoringRoutes)
teamScoped.route('/file-transfers', fileTransfersRoutes)
teamScoped.route('/skills', teamSkillsRoutes)
teamScoped.route('/database-connections', databaseConnectionsRoutes)
teamsRoutes.route('/:teamId', teamScoped)
