import { Hono } from 'hono'

import { claimConnectorOAuth, stagedGrantAccess } from '@/lib/connector-oauth'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { persistAsanaBinding } from '@/routes/asana-app'
import { persistCanvaBinding } from '@/routes/canva-integrations'
import { persistCloudflareBinding } from '@/routes/cloudflare-app'
import { persistDiscordBinding } from '@/routes/discord-app'
import { persistFigmaBinding } from '@/routes/figma-integrations'
import { persistGitlabBinding } from '@/routes/gitlab-app'
import { persistJiraBinding } from '@/routes/jira-app'
import { persistLinearBinding } from '@/routes/linear-app'
import { persistPlaudBinding } from '@/routes/plaud-app'
import { persistPosthogBinding } from '@/routes/posthog-app'
import { createRouter } from '@/routes/registry/router'
import { persistSentryBinding } from '@/routes/sentry-app'
import { persistSlackBinding } from '@/routes/slack-app'
import { persistSupabaseBinding } from '@/routes/supabase-integrations'
import { persistTrelloBinding } from '@/routes/trello-integrations'
import { persistVercelBinding } from '@/routes/vercel-integrations'

import type { ConnectorBindPersist } from '@/lib/connector-oauth'
import type { TeamAuthVariables } from '@/middleware/auth'

const PERSISTS = {
  asana: persistAsanaBinding,
  trello: persistTrelloBinding,
  cloudflare: persistCloudflareBinding,
  discord: persistDiscordBinding,
  figma: persistFigmaBinding,
  supabase: persistSupabaseBinding,
  vercel: persistVercelBinding,
  canva: persistCanvaBinding,
  gitlab: persistGitlabBinding,
  jira: persistJiraBinding,
  linear: persistLinearBinding,
  plaud: persistPlaudBinding,
  posthog: persistPosthogBinding,
  sentry: persistSentryBinding,
  slack: persistSlackBinding,
} as Record<string, ConnectorBindPersist<never>>

const router = createRouter(
  '/teams/:teamId/connector-oauth',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

// The requester's own client finishes a grant the provider callback staged,
// proving with the callback's one-time code that the approval reached it.
router.handle('teams.connectorOauth.complete.create', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const body = (await c.req.json().catch(() => null)) as { code?: unknown } | null

  if (typeof body?.code !== 'string' || !body.code) {
    throw new AppError(400, 'invalid_request', 'Body must include the callback code')
  }
  const ready = await claimConnectorOAuth({
    state: c.req.param('state'),
    code: body.code,
    teamId,
    userId: c.get('userId'),
    // Checked again now, not only when the flow started: connecting a workspace
    // is an administrator's job, while any member may link their own Discord.
    scope:
      c.get('teamRole') === 'ADMINISTRATOR'
        ? {}
        : { provider: 'discord', 'binding.pending.operation': 'link' },
  })
  const persist = PERSISTS[ready.provider]

  if (!persist) throw new AppError(404, 'oauth_not_ready', 'Unknown connector provider')

  const access = stagedGrantAccess(ready)

  return c.json(await persist(teamId, ready.binding as never, access))
})

export const connectorOAuthRoutes = router.mount()
