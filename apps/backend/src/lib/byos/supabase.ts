import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { redactSecrets } from '@/lib/secrets/scan'
import { teamByosBindings } from '@/models'

import { SUPABASE_READ_TOOL_SCHEMAS } from './supabase-read-tools'
import { SUPABASE_WRITE_TOOL_SCHEMAS, sanitizeSupabaseToolData } from './supabase-write-tools'

import type { SupabaseIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'
import type { z } from 'zod'

// Composio Supabase toolkit (docs.composio.dev/toolkits/supabase), pinned so a
// new toolkit release cannot open extra tools or change allowed tool schemas.
const VERSION = '20261211_00'

const TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  ...SUPABASE_READ_TOOL_SCHEMAS,
  ...SUPABASE_WRITE_TOOL_SCHEMAS,
}

export const SUPABASE_READ_TOOLS = new Set(Object.keys(SUPABASE_READ_TOOL_SCHEMAS))
export const SUPABASE_WRITE_TOOLS = new Set(Object.keys(SUPABASE_WRITE_TOOL_SCHEMAS))
export const SUPABASE_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))

export function isSupabaseWriteTool(tool: string): boolean {
  return SUPABASE_WRITE_TOOLS.has(tool)
}

export function supabaseToolArguments(tool: string, args: Record<string, unknown>) {
  const parsed = TOOL_SCHEMAS[tool]?.safeParse(args)

  if (!parsed?.success)
    throw new AppError(400, 'supabase_arguments_not_allowed', 'Unsupported Supabase tool arguments')

  return parsed.data
}

function supabaseAuthConfig(): Promise<string> {
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'supabase_not_configured',
      'Supabase connection is not configured on this server',
    )
  }

  return composioAuthConfigId('supabase')
}

export async function supabaseConnectLink(userId: string, callbackUrl: string) {
  const link = await composioRequest<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: await supabaseAuthConfig(), user_id: userId, callback_url: callbackUrl },
  )

  if (
    typeof link.connected_account_id !== 'string' ||
    !/^ca_[A-Za-z0-9_-]+$/u.test(link.connected_account_id)
  )
    throw new AppError(502, 'supabase_invalid_account', 'Invalid Supabase connected account')
  let redirect: URL

  try {
    redirect = new URL(link.redirect_url)
  } catch {
    throw new AppError(502, 'supabase_invalid_link', 'Invalid Supabase connection link')
  }

  if (
    redirect.protocol !== 'https:' ||
    redirect.hostname !== 'connect.composio.dev' ||
    redirect.port ||
    redirect.username ||
    redirect.password
  ) {
    throw new AppError(502, 'supabase_invalid_link', 'Invalid Supabase connection link')
  }

  return { authorizeUrl: redirect.href, accountId: link.connected_account_id }
}

export async function verifySupabaseConnection(accountId: string, userId: string) {
  const account = await composioRequest<{
    user_id?: string
    status?: string
    toolkit?: { slug?: string }
    auth_config?: { id?: string }
  }>('GET', `/connected_accounts/${encodeURIComponent(accountId)}`)

  if (
    account.status !== 'ACTIVE' ||
    account.user_id !== userId ||
    account.toolkit?.slug !== 'supabase' ||
    account.auth_config?.id !== (await supabaseAuthConfig())
  ) {
    throw new AppError(
      403,
      'supabase_reconnect_required',
      'Supabase connection is inactive or does not match this authorization',
    )
  }
}

/** The HTTP status Supabase answered a failed tool call with, from `data` or a JSON `error`. */
export function supabaseUpstreamStatus(data: unknown, error: unknown): number | undefined {
  let status = (data as { status_code?: unknown } | null | undefined)?.status_code

  if (status === undefined && typeof error === 'string') {
    try {
      status = (JSON.parse(error) as { status?: unknown } | null)?.status
    } catch {
      // A plain-text error carries no status.
    }
  }

  return typeof status === 'number' ? status : undefined
}

// A word holding `://` (percent-encoded too), or user:password@host without a scheme.
const URL_WORD = /(?::|%3a)(?:\/|%2f){2}|^[^/@:]*:[^@]*@./iu

// The error text can echo request URLs, connection strings and tokens. URLs go whole, host and all.
async function safeReason(error: unknown): Promise<string> {
  if (typeof error !== 'string') return ''
  const text = error
    // Nested JSON escapes quotes and slashes; unescaped, the patterns can read it.
    .replace(/\\{1,8}(["'/])/g, '$1')
    .replace(/[^\s"']+/gu, (word) => (URL_WORD.test(word) ? '[URL]' : word))
  const { redacted } = await redactSecrets(text)

  return redacted.slice(0, 2000)
}

export type ExecuteSupabaseOptions = {
  /** Legacy bindings omit writeEnabled and remain read-only until reconnected. */
  writeEnabled?: boolean
}

export async function executeSupabaseTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  options?: ExecuteSupabaseOptions,
) {
  if (!SUPABASE_TOOLS.has(tool))
    throw new AppError(400, 'supabase_tool_not_allowed', 'Unsupported Supabase tool')
  if (isSupabaseWriteTool(tool) && !options?.writeEnabled)
    throw new AppError(
      403,
      'supabase_write_not_enabled',
      'This Supabase connection is read-only; reconnect Supabase from the Desktop app to enable write access',
    )
  const toolArguments = supabaseToolArguments(tool, args)

  await verifySupabaseConnection(accountId, userId)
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

  if (!result.successful) {
    const status = supabaseUpstreamStatus(result.data, result.error)

    // A revoked or expired Supabase token comes back as a 401 tool error while
    // Composio still reports the account ACTIVE. Only reconnecting recovers from that.
    if (status === 401)
      throw new AppError(
        403,
        'supabase_reconnect_required',
        'Supabase no longer accepts this connection; reconnect Supabase to continue',
      )
    const log = `Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}`

    // A 4xx on a read is the request being refused (bad SQL, a missing permission): hand it back
    // with the reason so the caller can correct it. 429 keeps its status and generic text.
    // 408 is a timeout, not the caller's mistake, so it stays with the server failures.
    const refused = status !== undefined && status >= 400 && status < 500 && status !== 408

    if (!isSupabaseWriteTool(tool) && refused) {
      const reason = status === 429 ? '' : await safeReason(result.error)
      const detail = reason && `: ${reason}`

      throw new AppError(
        status as 400,
        'supabase_tool_failed',
        `Supabase refused this call (HTTP ${String(status)}, ${log})${detail}`,
        { upstreamStatus: status },
      )
    }
    throw new AppError(
      502,
      'supabase_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      `Supabase denied or could not complete this call (${log}).${
        isSupabaseWriteTool(tool) ? ' Do not automatically retry a write.' : ''
      }`,
    )
  }

  return { successful: true, data: sanitizeSupabaseToolData(tool, result.data) }
}

export async function findSupabaseIntegration(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<SupabaseIntegrationBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { supabaseIntegrations: 1 } },
  )

  return (doc?.supabaseIntegrations ?? []).find((b) => b.id.equals(bindingId)) ?? null
}
