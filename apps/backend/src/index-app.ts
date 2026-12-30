import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'
import { trimTrailingSlash } from 'hono/trailing-slash'

import openApiDocument from '@/generated/api/openapi.json'
import { configureTurnRunner } from '@/lib/agent/turn-runner'
import { errorHandler, notFoundHandler } from '@/lib/errors'
import { analyticsMiddleware } from '@/middleware/analytics'
import { responseCompression } from '@/middleware/compression'
import { jsonEtag } from '@/middleware/etag'
import { requestLog } from '@/middleware/request-log'
import { otelHono } from '@/otel'
import { adminRoutes } from '@/routes/admin'
import * as agentRoutes from '@/routes/agent'
import { botImportRoutes } from '@/routes/agent/routes-bot-imports'
import { agentJournal } from '@/routes/agent-journal'
import { agentSessions } from '@/routes/agent-sessions'
import { agentRemindersRoutes } from '@/routes/agent-reminders'
import { agentTriggersRoutes } from '@/routes/agent-triggers'
import { asanaAppRoutes } from '@/routes/asana-app'
import { auth } from '@/routes/auth'
import { avatarsRoutes } from '@/routes/avatars'
import { botFacesRoutes } from '@/routes/bot-faces'
import { claudeCodeRuntimeSkills } from '@/routes/claude-code-runtime-skills'
import { cliRoutes } from '@/routes/cli'
import { cliAuthRoutes } from '@/routes/cli-auth'
import { cloudflareAppRoutes } from '@/routes/cloudflare-app'
import { desktopRoutes } from '@/routes/desktop'
import { discordRoutes } from '@/routes/discord'
import { discordAppRoutes } from '@/routes/discord-app'
import { downloadHandoffRateLimitRoutes } from '@/routes/download-handoff-rate-limit'
import { feedbackRoutes } from '@/routes/feedback'
import { githubAppRoutes } from '@/routes/github-app'
import { gitlabAppRoutes } from '@/routes/gitlab-app'
import { health } from '@/routes/health'
import { invitationsRoutes } from '@/routes/invitations'
import { inviteLandingRoutes } from '@/routes/invite-landing'
import { jiraAppRoutes } from '@/routes/jira-app'
import { larkRoutes } from '@/routes/lark'
import { telegramRoutes } from '@/routes/telegram'
import { whatsappRoutes } from '@/routes/whatsapp'
import { linearAppRoutes } from '@/routes/linear-app'
import { meetingsRoutes } from '@/routes/meetings'
import { monidWebhookRoutes } from '@/routes/monid'
import { mcp } from '@/routes/mcp'
import { oauthRoutes } from '@/routes/oauth'
import { personalCredentialRoutes } from '@/routes/personal-credentials'
import { plaudAppRoutes } from '@/routes/plaud-app'
import { posthogAppRoutes } from '@/routes/posthog-app'
import { pushRoutes } from '@/routes/push-devices'
import { sentryAppRoutes } from '@/routes/sentry-app'
import { slackRoutes } from '@/routes/slack'
import { slackAppRoutes } from '@/routes/slack-app'
import { teamsRoutes } from '@/routes/teams'
import { trelloAppRoutes } from '@/routes/trello-app'
import { figmaAppRoutes } from '@/routes/figma-app'
import { supabaseAppRoutes } from '@/routes/supabase-app'
import { vercelAppRoutes } from '@/routes/vercel-app'
import { canvaAppRoutes } from '@/routes/canva-app'
import { vaultRoutes } from '@/routes/vault'
import { webhooksRoutes } from '@/routes/webhooks'
import { internalWellKnownRoutes, wellKnownRoutes } from '@/routes/well-known'

export { websocket } from '@/lib/websocket'

configureTurnRunner(agentRoutes)

export const app = new Hono()

app.use(trimTrailingSlash())
// Outermost on purpose: compress() drops Content-Length, and otelHono reads
// that header in its finally block for http.response.body.size. Registered
// first, compression runs after otel has recorded the uncompressed size, so
// the metric keeps its meaning and only the wire shrinks.
app.use('*', responseCompression())
app.use('*', requestId())
// otelHono must come right after requestId() so it can stamp the request_id
// on the server span; and before any route handlers / cors so the span
// covers the whole pipeline.
app.use('*', otelHono())
app.use('*', requestLog())
app.use(
  '*',
  cors({
    origin: '*',
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'X-Atlas-Locale',
      'X-Atlas-Url',
      'X-Atlas-Client',
    ],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }),
)
// Capture every request as a PostHog `api_request` event. After cors so
// preflights are visible to the skip filter; reads userId/teamId post-next.
app.use('*', analyticsMiddleware)
// Innermost, so request logs, spans and analytics record the 304 that is sent;
// still inside compression, so the tag hashes the uncompressed body.
app.use('*', jsonEtag())

app.get('/openapi.json', (c) => c.json(openApiDocument))
app.route('/health', health)
// Public OIDC issuer metadata for AWS BYOS web-identity federation. AWS STS
// fetches these unauthenticated, so they live outside the auth'd route tree.
app.route('/.well-known', wellKnownRoutes)
// The internal issuer's JWKS (conversation tokens), kept apart from the one above.
app.route('/internal/.well-known', internalWellKnownRoutes)
app.route('/auth', cliAuthRoutes)
app.route('/auth', auth)
app.route('/avatars', avatarsRoutes)
app.route('/bot-faces', botFacesRoutes)
// Server-to-server abuse fence for nuphos.ai's public email handoff. The route
// authenticates its caller and fails closed when shared Redis is unavailable.
app.route('/internal/download-handoff-rate-limit', downloadHandoffRateLimitRoutes)
app.route('/internal/claude-code-runtime-skills', claudeCodeRuntimeSkills)
app.route('/cli', cliRoutes)
app.route('/desktop', desktopRoutes)
app.route('/feedback', feedbackRoutes)
app.route('/push', pushRoutes)
app.route('/teams', teamsRoutes)
app.route('/invitations', invitationsRoutes)
app.route('/agent/triggers', agentTriggersRoutes)
app.route('/agent/reminders', agentRemindersRoutes)
app.route('/agent', botImportRoutes.mount())
app.route('/agent', agentRoutes.agent)

app.route('/agent-journal', agentJournal)
app.route('/webhooks', webhooksRoutes)
app.route('/agent-sessions', agentSessions)
// MCP (Model Context Protocol) server — lets external MCP clients (Claude Code,
// Codex, …) talk to the Nuphos Agent. See routes/mcp.ts.
app.route('/mcp', mcp)
// OAuth 2.1 authorization server backing the MCP flow (DCR + PKCE authorize +
// token). Unauthenticated by design — this IS the auth surface. See routes/oauth.ts.
app.route('/oauth', oauthRoutes)
// Team-invitation email landing page (deep-links into the app, download
// fallback). Unauthenticated by design — reached from an email click.
app.route('/invite', inviteLandingRoutes)
app.route('/github-app', githubAppRoutes)
app.route('/gitlab-app', gitlabAppRoutes)
app.route('/cloudflare-app', cloudflareAppRoutes)
app.route('/linear-app', linearAppRoutes)
app.route('/meetings', meetingsRoutes)
app.route('/monid', monidWebhookRoutes)
app.route('/personal-credentials', personalCredentialRoutes)
app.route('/vault', vaultRoutes)
app.route('/jira-app', jiraAppRoutes)
app.route('/asana-app', asanaAppRoutes)
app.route('/trello-app', trelloAppRoutes)
app.route('/figma-app', figmaAppRoutes)
app.route('/supabase-app', supabaseAppRoutes)
app.route('/vercel-app', vercelAppRoutes)
app.route('/canva-app', canvaAppRoutes)
app.route('/plaud-app', plaudAppRoutes)
app.route('/posthog-app', posthogAppRoutes)
app.route('/sentry-app', sentryAppRoutes)
app.route('/slack-app', slackAppRoutes)
app.route('/discord-app', discordAppRoutes)
app.route('/discord', discordRoutes)
app.route('/slack', slackRoutes)
app.route('/lark', larkRoutes)
app.route('/telegram', telegramRoutes)
app.route('/whatsapp', whatsappRoutes)
app.route('/admin', adminRoutes)

app.notFound(notFoundHandler)
app.onError(errorHandler)
