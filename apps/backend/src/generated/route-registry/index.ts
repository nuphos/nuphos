// Generated from the served routes and the current access code. Do not edit by hand:
// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.
import { mergeAreas } from '@/routes/registry/merge-areas'

import { adminPolicies } from './admin.policy'
import { adminRoutes } from './admin.routes'
import { agentPolicies } from './agent.policy'
import { agentRoutes } from './agent.routes'
import { agentJournalPolicies } from './agent-journal.policy'
import { agentJournalRoutes } from './agent-journal.routes'
import { agentSessionsPolicies } from './agent-sessions.policy'
import { agentSessionsRoutes } from './agent-sessions.routes'
import { asanaAppPolicies } from './asana-app.policy'
import { asanaAppRoutes } from './asana-app.routes'
import { authPolicies } from './auth.policy'
import { authRoutes } from './auth.routes'
import { avatarsPolicies } from './avatars.policy'
import { avatarsRoutes } from './avatars.routes'
import { botFacesPolicies } from './bot-faces.policy'
import { botFacesRoutes } from './bot-faces.routes'
import { canvaAppPolicies } from './canva-app.policy'
import { canvaAppRoutes } from './canva-app.routes'
import { cliPolicies } from './cli.policy'
import { cliRoutes } from './cli.routes'
import { cloudflareAppPolicies } from './cloudflare-app.policy'
import { cloudflareAppRoutes } from './cloudflare-app.routes'
import { desktopPolicies } from './desktop.policy'
import { desktopRoutes } from './desktop.routes'
import { discordPolicies } from './discord.policy'
import { discordRoutes } from './discord.routes'
import { discordAppPolicies } from './discord-app.policy'
import { discordAppRoutes } from './discord-app.routes'
import { feedbackPolicies } from './feedback.policy'
import { feedbackRoutes } from './feedback.routes'
import { figmaAppPolicies } from './figma-app.policy'
import { figmaAppRoutes } from './figma-app.routes'
import { githubAppPolicies } from './github-app.policy'
import { githubAppRoutes } from './github-app.routes'
import { gitlabAppPolicies } from './gitlab-app.policy'
import { gitlabAppRoutes } from './gitlab-app.routes'
import { healthPolicies } from './health.policy'
import { healthRoutes } from './health.routes'
import { internalPolicies } from './internal.policy'
import { internalRoutes } from './internal.routes'
import { invitationsPolicies } from './invitations.policy'
import { invitationsRoutes } from './invitations.routes'
import { invitePolicies } from './invite.policy'
import { inviteRoutes } from './invite.routes'
import { jiraAppPolicies } from './jira-app.policy'
import { jiraAppRoutes } from './jira-app.routes'
import { larkPolicies } from './lark.policy'
import { larkRoutes } from './lark.routes'
import { linearAppPolicies } from './linear-app.policy'
import { linearAppRoutes } from './linear-app.routes'
import { mcpPolicies } from './mcp.policy'
import { mcpRoutes } from './mcp.routes'
import { meetingsPolicies } from './meetings.policy'
import { meetingsRoutes } from './meetings.routes'
import { monidPolicies } from './monid.policy'
import { monidRoutes } from './monid.routes'
import { oauthPolicies } from './oauth.policy'
import { oauthRoutes } from './oauth.routes'
import { openapiJsonPolicies } from './openapi-json.policy'
import { openapiJsonRoutes } from './openapi-json.routes'
import { personalCredentialsPolicies } from './personal-credentials.policy'
import { personalCredentialsRoutes } from './personal-credentials.routes'
import { plansPolicies } from './plans.policy'
import { plansRoutes } from './plans.routes'
import { plaudAppPolicies } from './plaud-app.policy'
import { plaudAppRoutes } from './plaud-app.routes'
import { posthogAppPolicies } from './posthog-app.policy'
import { posthogAppRoutes } from './posthog-app.routes'
import { pushPolicies } from './push.policy'
import { pushRoutes } from './push.routes'
import { sentryAppPolicies } from './sentry-app.policy'
import { sentryAppRoutes } from './sentry-app.routes'
import { slackPolicies } from './slack.policy'
import { slackRoutes } from './slack.routes'
import { slackAppPolicies } from './slack-app.policy'
import { slackAppRoutes } from './slack-app.routes'
import { supabaseAppPolicies } from './supabase-app.policy'
import { supabaseAppRoutes } from './supabase-app.routes'
import { teamsPolicies } from './teams.policy'
import { teamsRoutes } from './teams.routes'
import { telegramPolicies } from './telegram.policy'
import { telegramRoutes } from './telegram.routes'
import { trelloAppPolicies } from './trello-app.policy'
import { trelloAppRoutes } from './trello-app.routes'
import { vaultPolicies } from './vault.policy'
import { vaultRoutes } from './vault.routes'
import { vercelAppPolicies } from './vercel-app.policy'
import { vercelAppRoutes } from './vercel-app.routes'
import { webhooksPolicies } from './webhooks.policy'
import { webhooksRoutes } from './webhooks.routes'
import { wellKnownPolicies } from './well-known.policy'
import { wellKnownRoutes } from './well-known.routes'
import { whatsappPolicies } from './whatsapp.policy'
import { whatsappRoutes } from './whatsapp.routes'

export const routes = mergeAreas(
  adminRoutes,
  agentRoutes,
  agentJournalRoutes,
  agentSessionsRoutes,
  asanaAppRoutes,
  authRoutes,
  avatarsRoutes,
  botFacesRoutes,
  canvaAppRoutes,
  cliRoutes,
  cloudflareAppRoutes,
  desktopRoutes,
  discordRoutes,
  discordAppRoutes,
  feedbackRoutes,
  figmaAppRoutes,
  githubAppRoutes,
  gitlabAppRoutes,
  healthRoutes,
  internalRoutes,
  invitationsRoutes,
  inviteRoutes,
  jiraAppRoutes,
  larkRoutes,
  linearAppRoutes,
  mcpRoutes,
  meetingsRoutes,
  monidRoutes,
  oauthRoutes,
  openapiJsonRoutes,
  personalCredentialsRoutes,
  plansRoutes,
  plaudAppRoutes,
  posthogAppRoutes,
  pushRoutes,
  sentryAppRoutes,
  slackRoutes,
  slackAppRoutes,
  supabaseAppRoutes,
  teamsRoutes,
  telegramRoutes,
  trelloAppRoutes,
  vaultRoutes,
  vercelAppRoutes,
  webhooksRoutes,
  wellKnownRoutes,
  whatsappRoutes,
)

export const policies = mergeAreas(
  adminPolicies,
  agentPolicies,
  agentJournalPolicies,
  agentSessionsPolicies,
  asanaAppPolicies,
  authPolicies,
  avatarsPolicies,
  botFacesPolicies,
  canvaAppPolicies,
  cliPolicies,
  cloudflareAppPolicies,
  desktopPolicies,
  discordPolicies,
  discordAppPolicies,
  feedbackPolicies,
  figmaAppPolicies,
  githubAppPolicies,
  gitlabAppPolicies,
  healthPolicies,
  internalPolicies,
  invitationsPolicies,
  invitePolicies,
  jiraAppPolicies,
  larkPolicies,
  linearAppPolicies,
  mcpPolicies,
  meetingsPolicies,
  monidPolicies,
  oauthPolicies,
  openapiJsonPolicies,
  personalCredentialsPolicies,
  plansPolicies,
  plaudAppPolicies,
  posthogAppPolicies,
  pushPolicies,
  sentryAppPolicies,
  slackPolicies,
  slackAppPolicies,
  supabaseAppPolicies,
  teamsPolicies,
  telegramPolicies,
  trelloAppPolicies,
  vaultPolicies,
  vercelAppPolicies,
  webhooksPolicies,
  wellKnownPolicies,
  whatsappPolicies,
)
