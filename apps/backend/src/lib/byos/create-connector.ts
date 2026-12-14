import { Hono } from 'hono'

import { errorHandler, AppError } from '@/lib/errors'
import { requireTeamMember } from '@/middleware/auth'

import type { CloudConnectorProvider, ConnectorKind } from './connector-kinds'
import type { TeamAuthVariables } from '@/middleware/auth'

export type { CloudConnectorProvider, ConnectorKind } from './connector-kinds'

// Explicit kinds and a fixed mount: the MCP tools cannot dispatch an arbitrary
// API path, impersonate another user, or choose a different team.
async function bindingRoutes(kind: ConnectorKind) {
  switch (kind) {
    case 'aws':
      return (await import('@/routes/aws-accounts')).awsAccountsRoutes
    case 'gcp':
      return (await import('@/routes/gcp-projects')).gcpProjectsRoutes
    case 'azure':
      return (await import('@/routes/azure-accounts')).azureAccountsRoutes
    case 'tencent':
      return (await import('@/routes/tencent-accounts')).tencentAccountsRoutes
    case 'aliyun':
      return (await import('@/routes/aliyun-accounts')).aliyunAccountsRoutes
    case 'volcengine':
      return (await import('@/routes/volcengine-accounts')).volcengineAccountsRoutes
    case 'huawei':
      return (await import('@/routes/huawei-accounts')).huaweiAccountsRoutes
    case 'betterstack':
      return (await import('@/routes/betterstack-integrations')).betterStackIntegrationsRoutes
    case 'uptime-kuma':
      return (await import('@/routes/uptime-kuma-instances')).uptimeKumaInstancesRoutes
    case 'mcp-servers':
      return (await import('@/routes/team-mcp-servers')).teamMcpServersRoutes
  }
}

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
    await next()
  })
  app.use('/teams/:teamId/*', requireTeamMember())
  app.route('/teams/:teamId/connectors', await bindingRoutes(kind))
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
    const error = result.error as { message?: string; code?: string } | undefined

    throw new AppError(
      response.status as AppError['status'],
      error?.code ?? (method === 'POST' ? 'connector_creation_failed' : 'connector_request_failed'),
      error?.message ?? 'Could not change the connector',
    )
  }

  return result
}
