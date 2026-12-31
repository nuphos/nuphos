import { figmaIntegrationsRoutes } from '@/routes/figma-integrations'
import { monidIntegrationsRoutes } from '@/routes/monid-integrations'
import { notionIntegrationsRoutes } from '@/routes/notion-integrations'
import { resendIntegrationsRoutes } from '@/routes/resend-integrations'
import { supabaseIntegrationsRoutes } from '@/routes/supabase-integrations'
import { upstashAccountsRoutes } from '@/routes/upstash-accounts'
import { vercelIntegrationsRoutes } from '@/routes/vercel-integrations'
import { canvaIntegrationsRoutes } from '@/routes/canva-integrations'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { Hono } from 'hono'

/** Connectors bound with a pasted API key or token, mounted under a team. */
export function registerTokenConnectorRoutes<V extends TeamAuthVariables>(
  teamScoped: Hono<{ Variables: V }>,
): void {
  teamScoped.route('/monid-integrations', monidIntegrationsRoutes)
  teamScoped.route('/notion-integrations', notionIntegrationsRoutes)
  teamScoped.route('/upstash-accounts', upstashAccountsRoutes)
  teamScoped.route('/resend-integrations', resendIntegrationsRoutes)
  teamScoped.route('/figma-integrations', figmaIntegrationsRoutes)
  teamScoped.route('/supabase-integrations', supabaseIntegrationsRoutes)
  teamScoped.route('/vercel-integrations', vercelIntegrationsRoutes)
  teamScoped.route('/canva-integrations', canvaIntegrationsRoutes)
}
