import { Hono } from 'hono'

import { errorHandler, AppError } from '@/lib/errors'
import { mintPrincipal } from '@/lib/identity/principal'
import { requireTeamMember } from '@/middleware/auth'

import type { CloudConnectorProvider, ConnectorKind } from './connector-kinds'
import type { TeamAuthVariables } from '@/middleware/auth'

export type { CloudConnectorProvider, ConnectorKind } from './connector-kinds'

// Explicit kinds and a fixed mount: the MCP tools cannot dispatch an arbitrary
// API path, impersonate another user, or choose a different team.
const BINDING_ROUTES = {
  aws: async () => (await import('@/routes/aws-accounts')).awsAccountsRoutes,
  gcp: async () => (await import('@/routes/gcp-projects')).gcpProjectsRoutes,
  azure: async () => (await import('@/routes/azure-accounts')).azureAccountsRoutes,
  tencent: async () => (await import('@/routes/tencent-accounts')).tencentAccountsRoutes,
  aliyun: async () => (await import('@/routes/aliyun-accounts')).aliyunAccountsRoutes,
  volcengine: async () => (await import('@/routes/volcengine-accounts')).volcengineAccountsRoutes,
  huawei: async () => (await import('@/routes/huawei-accounts')).huaweiAccountsRoutes,
  betterstack: async () =>
    (await import('@/routes/betterstack-integrations')).betterStackIntegrationsRoutes,
  'uptime-kuma': async () =>
    (await import('@/routes/uptime-kuma-instances')).uptimeKumaInstancesRoutes,
  'mcp-servers': async () => (await import('@/routes/team-mcp-servers')).teamMcpServersRoutes,
  cloudflare: async () => (await import('@/routes/cloudflare-accounts')).cloudflareAccountsRoutes,
  linode: async () => (await import('@/routes/linode-accounts')).linodeAccountsRoutes,
  hetzner: async () => (await import('@/routes/hetzner-accounts')).hetznerAccountsRoutes,
  tailscale: async () => (await import('@/routes/tailscale-clients')).tailscaleClientsRoutes,
  vanta: async () => (await import('@/routes/vanta-integrations')).vantaIntegrationsRoutes,
  secureframe: async () =>
    (await import('@/routes/secureframe-integrations')).secureframeIntegrationsRoutes,
  resend: async () => (await import('@/routes/resend-integrations')).resendIntegrationsRoutes,
  monid: async () => (await import('@/routes/monid-integrations')).monidIntegrationsRoutes,
  grafana: async () => (await import('@/routes/grafana-instances')).grafanaInstancesRoutes,
  sonarqube: async () =>
    (await import('@/routes/sonarqube-integrations')).sonarqubeIntegrationsRoutes,
  notion: async () => (await import('@/routes/notion-integrations')).notionIntegrationsRoutes,
  upstash: async () => (await import('@/routes/upstash-accounts')).upstashAccountsRoutes,
  zeabur: async () => (await import('@/routes/zeabur-providers')).zeaburProvidersRoutes,
  onprem: async () => (await import('@/routes/onprem-clusters')).onpremClustersRoutes,
  github: async () => (await import('@/routes/github-installations')).githubInstallationsRoutes,
  gitlab: async () => (await import('@/routes/gitlab-bindings')).gitlabBindingsRoutes,
  linear: async () => (await import('@/routes/linear-workspaces')).linearWorkspacesRoutes,
  jira: async () => (await import('@/routes/jira-sites')).jiraSitesRoutes,
  asana: async () => (await import('@/routes/asana-accounts')).asanaAccountsRoutes,
  sentry: async () => (await import('@/routes/sentry-accounts')).sentryAccountsRoutes,
  trello: async () => (await import('@/routes/trello-integrations')).trelloIntegrationsRoutes,
  posthog: async () => (await import('@/routes/posthog-integrations')).posthogIntegrationsRoutes,
  plaud: async () => (await import('@/routes/plaud-accounts')).plaudAccountsRoutes,
  figma: async () => (await import('@/routes/figma-integrations')).figmaIntegrationsRoutes,
  supabase: async () => (await import('@/routes/supabase-integrations')).supabaseIntegrationsRoutes,
  vercel: async () => (await import('@/routes/vercel-integrations')).vercelIntegrationsRoutes,
  canva: async () => (await import('@/routes/canva-integrations')).canvaIntegrationsRoutes,
} satisfies Record<ConnectorKind, () => Promise<unknown>>

/** Same validation, live membership and cloud preflight as Add connector. */
export function createCloudConnector(
  actor: { userId: string; teamId: string },
  provider: CloudConnectorProvider,
  configuration: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return connectorRequest(actor, provider, 'POST', undefined, configuration)
}

/**
 * One request to a connector kind's own routes, as the actor: `POST /` adds,
 * `PATCH /:id` edits and `DELETE /:id` removes, with the route's own
 * validation, role check, limits and uniqueness.
 */
export async function connectorRequest(
  actor: { userId: string; teamId: string },
  kind: ConnectorKind,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  id?: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('userId', actor.userId)
    // The agent's own tool call, not its person's.
    c.set('principal', mintPrincipal('conversation', actor.userId))
    await next()
  })
  app.use('/teams/:teamId/*', requireTeamMember())
  app.route('/teams/:teamId/connectors', await BINDING_ROUTES[kind]())
  const base = `/teams/${encodeURIComponent(actor.teamId)}/connectors`
  const path = id === undefined ? base : `${base}/${encodeURIComponent(id)}`
  const response = await app.request(path, {
    method,
    ...(body
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  const result = (await response.json().catch(() => ({}))) as Record<string, unknown>

  if (!response.ok) {
    const error = result.error as RouteError | undefined

    throw new AppError(
      response.status as AppError['status'],
      error?.code ?? (method === 'POST' ? 'connector_creation_failed' : 'connector_request_failed'),
      refusal(error),
      error?.details,
    )
  }

  return result
}

type RouteError = {
  message?: string
  code?: string
  /** A refused body carries zod's flattened issues here. */
  details?: { formErrors?: string[]; fieldErrors?: Record<string, string[] | undefined> }
}

/** The route's message, with the fields it refused: the agent reads only the message. */
function refusal(error: RouteError | undefined): string {
  const message = error?.message ?? 'Could not change the connector'
  const problems = [
    ...(error?.details?.formErrors ?? []),
    ...Object.entries(error?.details?.fieldErrors ?? {}).map(
      ([field, reasons]) => `${field}: ${(reasons ?? []).join(', ')}`,
    ),
  ]

  return problems.length ? `${message} (${problems.join('; ')})` : message
}
