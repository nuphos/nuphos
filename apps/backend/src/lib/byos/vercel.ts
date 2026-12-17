import { config } from '@/config'
import { VERCEL_READ_TOOL_SCHEMAS } from '@/lib/byos/vercel-read-tools'
import { VERCEL_WRITE_TOOL_SCHEMAS } from '@/lib/byos/vercel-write-tools'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { vercelRestCall } from '@/lib/byos/vercel-rest'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { VercelIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Composio Vercel toolkit (docs.composio.dev/toolkits/vercel), pinned so a new
// toolkit release cannot change what an allowed tool does.
const VERSION = '20261118_00'

const TOOL_SCHEMAS = {
  ...VERCEL_READ_TOOL_SCHEMAS,
  ...VERCEL_WRITE_TOOL_SCHEMAS,
}

export const VERCEL_READ_TOOLS = new Set(Object.keys(VERCEL_READ_TOOL_SCHEMAS))
export const VERCEL_WRITE_TOOLS = new Set(Object.keys(VERCEL_WRITE_TOOL_SCHEMAS))
export const VERCEL_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))

const ENV_WRITE_TOOLS = new Set([
  'VERCEL_ADD_ENVIRONMENT_VARIABLE',
  'VERCEL_EDIT_PROJECT_ENV',
  'VERCEL_DELETE_PROJECT_ENV',
])
const PROJECT_RESPONSE_TOOLS = new Set([
  'VERCEL_GET_PROJECT',
  'VERCEL_LIST_PROJECTS',
  'VERCEL_CREATE_PROJECT2',
  'VERCEL_UPDATE_PROJECT2',
])
const ENV_SECRET_KEYS = new Set(['value', 'decrypted'])
const PROJECT_SECRET_KEYS = new Set(['protectionBypass', 'env'])

function omitKeys(value: unknown, blocked: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => omitKeys(item, blocked))
  if (!value || typeof value !== 'object') return value
  const cleaned: Record<string, unknown> = {}

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (blocked.has(key)) continue
    cleaned[key] = omitKeys(entry, blocked)
  }

  return cleaned
}

/**
 * Strips sensitive fields that upstream Vercel responses can include:
 * - `value` and `decrypted` on env-variable write responses
 * - `protectionBypass` and `env` on project read/write responses
 */
export function sanitizeVercelToolData(tool: string, data: unknown): unknown {
  if (ENV_WRITE_TOOLS.has(tool)) return omitKeys(data, ENV_SECRET_KEYS)
  if (PROJECT_RESPONSE_TOOLS.has(tool)) return omitKeys(data, PROJECT_SECRET_KEYS)

  return data
}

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

/**
 * A tool error showing the upstream token was revoked or expired: either a JSON
 * error with HTTP 401, or Composio's plain string embedding Vercel's
 * `"invalidToken":true` 403 body (a one-hour token that was never renewed).
 */
export function vercelTokenRevoked(error: unknown): boolean {
  if (typeof error !== 'string') return false
  if (/"invalidToken"\s*:\s*true/u.test(error)) return true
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

/** A tool error where Vercel accepted the token but refused the call (403, missing permission or scope). */
export function vercelPermissionDenied(error: unknown): boolean {
  return typeof error === 'string' && /\(403\)|don't have permission/iu.test(error)
}

function checkedToolArguments(
  tool: string,
  args: Record<string, unknown>,
  options?: { writeEnabled?: boolean },
) {
  if (!VERCEL_TOOLS.has(tool))
    throw new AppError(400, 'vercel_tool_not_allowed', 'Unsupported Vercel tool')
  if (VERCEL_WRITE_TOOLS.has(tool) && !options?.writeEnabled)
    throw new AppError(
      403,
      'vercel_write_not_enabled',
      'This Vercel connection is read-only. Reconnect Vercel to authorize write access.',
    )

  return vercelToolArguments(tool, args)
}

/** Runs a tool for a binding: straight against Vercel when it has an installation, else through Composio. */
export async function executeVercelBindingTool(
  binding: VercelIntegrationBinding,
  tool: string,
  args: Record<string, unknown>,
) {
  const options = { writeEnabled: Boolean(binding.writeEnabled) }

  if (!binding.installationId)
    return executeVercelTool(binding.composioAccountId, binding.composioUserId, tool, args, options)
  const data = await vercelRestCall(
    binding.installationId,
    tool,
    checkedToolArguments(tool, args, options),
  )

  return { successful: true, data: sanitizeVercelToolData(tool, data) }
}

export async function executeVercelTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  options?: { writeEnabled?: boolean },
) {
  const toolArguments = checkedToolArguments(tool, args, options)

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

  // A revoked or expired Vercel token comes back as a 401 or `invalidToken` 403 tool error while
  // Composio still reports the account ACTIVE. Only reconnecting recovers from that.
  if (!result.successful && vercelTokenRevoked(result.error))
    throw new AppError(
      403,
      'vercel_reconnect_required',
      'Vercel no longer accepts this connection; connect Vercel again and remove this one',
    )
  if (!result.successful && vercelPermissionDenied(result.error))
    throw new AppError(
      403,
      'vercel_permission_denied',
      `Vercel denied this call: the connection or the Vercel account lacks the required permission or scope (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
    )
  if (!result.successful)
    throw new AppError(
      502,
      'vercel_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      `Vercel denied or could not complete this call (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
    )

  return { successful: true, data: sanitizeVercelToolData(tool, result.data) }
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
