import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { VercelIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Composio Vercel toolkit (docs.composio.dev/toolkits/vercel), pinned so a new
// toolkit release cannot introduce a secret-reading or grant-mutating tool
// under a different name.
const VERSION = '20261118_00'

const TOOL_SLUG = /^VERCEL_[A-Z0-9_]{1,100}$/u

// Tools that stay blocked on the backend even with a write-capable grant:
// - OAUTH / TOKEN / SECRET: manage auth or Edge Config tokens instead of project resources.
// - Env-var reads/pulls: environment variable values are secrets and must not be exfiltrated.
//   (Writes like VERCEL_ADD_ENVIRONMENT_VARIABLE and custom environment metadata tools like
//   VERCEL_GET_CUSTOM_ENVIRONMENT remain available.)
// - DELETE_USER / DELETE_CONFIGURATION: delete the Vercel account or integration configuration.
const BLOCKED_GRANT_OR_ACCOUNT = /OAUTH|TOKEN|SECRET|DELETE_USER|DELETE_CONFIGURATION/u
const ENV_READ_VERB = /^VERCEL_(?:GET|LIST|FILTER|PULL|READ)_/u
const ENV_VAR_SUFFIX = /_(?:ENVS?|ENV_VARS?|ENV_VARIABLES?|ENVIRONMENT_VARIABLES?)\d*$/u

function isBlockedVercelTool(tool: string): boolean {
  return (
    BLOCKED_GRANT_OR_ACCOUNT.test(tool) || (ENV_READ_VERB.test(tool) && ENV_VAR_SUFFIX.test(tool))
  )
}

/** Whether a Composio Vercel tool slug is valid and permitted by the server security policy. */
export function isVercelToolAllowed(tool: string): boolean {
  return TOOL_SLUG.test(tool) && !isBlockedVercelTool(tool)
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
  if (!TOOL_SLUG.test(tool)) throw new AppError(400, 'vercel_invalid_tool', 'Invalid Vercel tool')
  if (isBlockedVercelTool(tool))
    throw new AppError(
      403,
      'vercel_tool_not_allowed',
      'This Vercel tool is not available to agents because it reads secrets or manages tokens, the account, or integration configurations',
    )

  await verifyVercelConnection(accountId, userId)
  const result = await composioRequest<{
    successful: boolean
    data: unknown
    error?: unknown
    log_id?: unknown
  }>('POST', `/tools/execute/${tool}`, {
    connected_account_id: accountId,
    user_id: userId,
    arguments: args,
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
      `Vercel denied or could not complete this call (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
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
