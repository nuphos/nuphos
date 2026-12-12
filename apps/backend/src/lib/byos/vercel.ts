import { z } from 'zod'

import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { VercelIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Composio Vercel toolkit (docs.composio.dev/toolkits/vercel), pinned so a new
// toolkit release cannot change what an allowed tool does.
const VERSION = '20261118_00'

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/u)
// A deployment id (dpl_…) or its *.vercel.app host name.
const idOrUrl = z.string().regex(/^[A-Za-z0-9_.-]{1,253}$/u)
const ms = z.number().int().nonnegative()
const limit = z.number().int().min(1).max(100)
const scope = { teamId: id.optional(), slug: id.optional() }

// Read-only by construction: only these tools are forwarded. Every write tool
// (deploys, promotions, env vars, domains, DNS, firewall) is refused, and so are
// environment variable reads, whose values are secrets.
const TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  VERCEL_GET_AUTH_USER: z.object({}).strict(),
  VERCEL_LIST_TEAMS: z
    .object({ limit: limit.optional(), since: ms.optional(), until: ms.optional() })
    .strict(),
  VERCEL_LIST_PROJECTS: z
    .object({
      teamId: id.optional(),
      search: z.string().max(100).optional(),
      limit: limit.optional(),
      since: ms.optional(),
      until: ms.optional(),
    })
    .strict(),
  VERCEL_GET_PROJECT: z.object({ projectIdOrName: id, teamId: id.optional() }).strict(),
  VERCEL_GET_DEPLOYMENTS: z
    .object({
      ...scope,
      projectId: id.optional(),
      app: z.string().max(100).optional(),
      sha: z
        .string()
        .regex(/^[a-f0-9]{7,40}$/u)
        .optional(),
      branch: z.string().max(250).optional(),
      state: z.string().max(100).optional(),
      target: z.string().max(100).optional(),
      limit: limit.optional(),
      since: ms.optional(),
      until: ms.optional(),
    })
    .strict(),
  VERCEL_GET_DEPLOYMENT: z.object({ ...scope, idOrUrl }).strict(),
  VERCEL_GET_DEPLOYMENT_EVENTS2: z
    .object({
      ...scope,
      idOrUrl,
      direction: z.enum(['forward', 'backward']).optional(),
      limit: z.number().int().min(-1).max(1000).optional(),
      since: ms.optional(),
      until: ms.optional(),
      builds: z.union([z.literal(0), z.literal(1)]).optional(),
      statusCode: z.string().max(16).optional(),
    })
    .strict(),
  VERCEL_GET_RUNTIME_LOGS: z.object({ ...scope, projectId: id, deploymentId: id }).strict(),
  VERCEL_LIST_DOMAINS: z
    .object({ ...scope, limit: limit.optional(), since: ms.optional(), until: ms.optional() })
    .strict(),
  VERCEL_GET_PROJECT_DOMAINS: z
    .object({
      ...scope,
      idOrName: id,
      production: z.boolean().optional(),
      verified: z.boolean().optional(),
      limit: limit.optional(),
    })
    .strict(),
}

export const VERCEL_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))

export function vercelToolArguments(tool: string, args: Record<string, unknown>) {
  const parsed = TOOL_SCHEMAS[tool]?.safeParse(args)

  if (!parsed?.success)
    throw new AppError(400, 'vercel_arguments_not_allowed', 'Unsupported Vercel tool arguments')

  return parsed.data
}

function vercelAuthConfig(): Promise<string> {
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'vercel_not_configured',
      'Vercel connection is not configured on this server',
    )
  }

  return composioAuthConfigId('vercel', 'custom_oauth')
}

export async function vercelConnectLink(userId: string, callbackUrl: string) {
  const link = await composioRequest<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: await vercelAuthConfig(), user_id: userId, callback_url: callbackUrl },
  )

  if (
    typeof link.connected_account_id !== 'string' ||
    !/^ca_[A-Za-z0-9_-]+$/u.test(link.connected_account_id)
  )
    throw new AppError(502, 'vercel_invalid_account', 'Invalid Vercel connected account')
  let redirect: URL

  try {
    redirect = new URL(link.redirect_url)
  } catch {
    throw new AppError(502, 'vercel_invalid_link', 'Invalid Vercel connection link')
  }

  if (
    redirect.protocol !== 'https:' ||
    redirect.hostname !== 'connect.composio.dev' ||
    redirect.port ||
    redirect.username ||
    redirect.password
  ) {
    throw new AppError(502, 'vercel_invalid_link', 'Invalid Vercel connection link')
  }

  return { authorizeUrl: redirect.href, accountId: link.connected_account_id }
}

export async function verifyVercelConnection(accountId: string, userId: string) {
  const account = await composioRequest<{
    user_id?: string
    status?: string
    toolkit?: { slug?: string }
    auth_config?: { id?: string }
  }>('GET', `/connected_accounts/${encodeURIComponent(accountId)}`)

  if (
    account.status !== 'ACTIVE' ||
    account.user_id !== userId ||
    account.toolkit?.slug !== 'vercel' ||
    account.auth_config?.id !== (await vercelAuthConfig())
  ) {
    throw new AppError(
      403,
      'vercel_reconnect_required',
      'Vercel connection is inactive or does not match this authorization',
    )
  }
}

/** A tool error carrying HTTP 401: the upstream token was revoked or expired. */
export function vercelTokenRevoked(error: unknown): boolean {
  if (typeof error !== 'string') return false
  try {
    const parsed: unknown = JSON.parse(error)

    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { status?: unknown }).status === 401
    )
  } catch {
    return false
  }
}

export async function executeVercelTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
) {
  if (!VERCEL_TOOLS.has(tool))
    throw new AppError(400, 'vercel_tool_not_allowed', 'Unsupported Vercel tool')
  const toolArguments = vercelToolArguments(tool, args)

  await verifyVercelConnection(accountId, userId)
  const result = await composioRequest<{
    successful: boolean
    data: unknown
    error?: unknown
    log_id?: unknown
  }>('POST', `/tools/execute/${tool}`, {
    connected_account_id: accountId,
    user_id: userId,
    arguments: toolArguments,
    version: VERSION,
  })

  // A revoked or expired Vercel token comes back as a 401 tool error while
  // Composio still reports the account ACTIVE. Only reconnecting recovers from that.
  if (!result.successful && vercelTokenRevoked(result.error))
    throw new AppError(
      403,
      'vercel_reconnect_required',
      'Vercel no longer accepts this connection; connect Vercel again and remove this one',
    )
  if (!result.successful)
    throw new AppError(
      502,
      'vercel_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      `Vercel denied or could not complete this read (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
    )

  return { successful: true, data: result.data }
}

export async function findVercelIntegration(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<VercelIntegrationBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { vercelIntegrations: 1 } },
  )

  return (doc?.vercelIntegrations ?? []).find((b) => b.id.equals(bindingId)) ?? null
}
