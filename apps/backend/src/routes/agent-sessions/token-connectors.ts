import { Hono } from 'hono'

import { figmaScoped } from '@/routes/agent-sessions/figma'
import { plaudScoped } from '@/routes/agent-sessions/plaud'
import { posthogScoped } from '@/routes/agent-sessions/posthog'
import { resendScoped, sentryScoped } from '@/routes/agent-sessions/resend-sentry'
import { supabaseScoped } from '@/routes/agent-sessions/supabase'
import { trelloScoped } from '@/routes/agent-sessions/trello'
import { vercelScoped } from '@/routes/agent-sessions/vercel'
import { sessionPersonalCredentialTokenRoutes } from '@/routes/personal-credential-handouts'
import { canvaScoped } from '@/routes/agent-sessions/canva'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { AgentVars } from '@/routes/agent-sessions/shared'

// Connectors whose credential is handed out only to a conversation that selected
// the binding (their *IntegrationIds default to []), mounted under the team scope.
export const sessionScopedConnectors = new Hono<{ Variables: AgentVars & TeamAuthVariables }>()

sessionScopedConnectors.route('/resend-integrations/:integrationId', resendScoped)
sessionScopedConnectors.route('/trello-integrations/:integrationId', trelloScoped)
sessionScopedConnectors.route('/sentry-accounts/:bindingId', sentryScoped)
sessionScopedConnectors.route('/posthog-integrations/:integrationId', posthogScoped)
sessionScopedConnectors.route('/plaud-accounts/:bindingId', plaudScoped)
sessionScopedConnectors.route('/figma-integrations/:integrationId', figmaScoped)
sessionScopedConnectors.route('/supabase-integrations/:integrationId', supabaseScoped)
sessionScopedConnectors.route('/vercel-integrations/:integrationId', vercelScoped)

// The member's own GitHub, Linear and Google tokens. credential-hints lists them as
// `personal-credentials/:provider/token`, and get_credential vends that path under
// the session's team mount, so the handout is mounted here as well as under
// /teams/:teamId. The route itself checks the conversation token and its selection.
sessionScopedConnectors.route('/personal-credentials', sessionPersonalCredentialTokenRoutes)
sessionScopedConnectors.route('/canva-integrations/:integrationId', canvaScoped)
