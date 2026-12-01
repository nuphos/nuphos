import { z } from 'zod'

import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { SupabaseIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Composio Supabase toolkit (docs.composio.dev/toolkits/supabase), pinned so a
// new toolkit release cannot change what an allowed tool does.
const VERSION = '20261116_00'

// A project ref: 20 lowercase letters.
const ref = z.string().regex(/^[a-z]{20}$/u)
const schemaName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/u)
const isoTime = z.string().datetime({ offset: true })

// Read-only by construction: only these tools are forwarded. Composio's managed
// Supabase grant has the `all` scope, so this list is what keeps a connection
// read-only. SQL runs only through Supabase's read-only endpoint, as
// supabase_read_only_user. Tools that return API keys, signing keys or secrets
// are refused with every write tool.
const TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  SUPABASE_GET_PROFILE: z.object({}).strict(),
  SUPABASE_LIST_ALL_ORGANIZATIONS: z.object({}).strict(),
  SUPABASE_LIST_ALL_PROJECTS: z.object({}).strict(),
  SUPABASE_GET_PROJECT: z.object({ ref }).strict(),
  SUPABASE_GETS_PROJECT_S_SERVICE_HEALTH_STATUS: z
    .object({ ref, services: z.array(z.string().max(32)).max(16).optional() })
    .strict(),
  SUPABASE_LIST_TABLES: z
    .object({
      project_ref: ref,
      schemas: z.array(schemaName).max(32).optional(),
      include_views: z.boolean().optional(),
      include_metadata: z.boolean().optional(),
      include_system_schemas: z.boolean().optional(),
    })
    .strict(),
  SUPABASE_GET_TABLE_SCHEMAS: z
    .object({
      project_ref: ref,
      table_names: z.array(z.string().max(128)).min(1).max(50),
      include_indexes: z.boolean().optional(),
      include_relationships: z.boolean().optional(),
      exclude_null_values: z.boolean().optional(),
    })
    .strict(),
  SUPABASE_RUN_READ_ONLY_QUERY: z
    .object({
      ref,
      query: z.string().min(1).max(20_000),
      parameters: z.array(z.unknown()).max(100).optional(),
    })
    .strict(),
  SUPABASE_GET_PROJECT_LOGS: z
    .object({
      ref,
      sql: z.string().max(10_000).optional(),
      iso_timestamp_start: isoTime.optional(),
      iso_timestamp_end: isoTime.optional(),
    })
    .strict(),
  SUPABASE_LIST_FUNCTIONS: z.object({ ref }).strict(),
  SUPABASE_LIST_MIGRATION_HISTORY: z.object({ ref }).strict(),
  SUPABASE_GET_SECURITY_ADVISORS: z
    .object({ ref, lint_type: z.string().max(64).optional() })
    .strict(),
  SUPABASE_GET_PERFORMANCE_ADVISORS: z.object({ ref }).strict(),
}

export const SUPABASE_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))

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

/** A tool error carrying HTTP 401: the upstream token was revoked or expired. */
export function supabaseTokenRevoked(error: unknown): boolean {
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

export async function executeSupabaseTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
) {
  if (!SUPABASE_TOOLS.has(tool))
    throw new AppError(400, 'supabase_tool_not_allowed', 'Unsupported Supabase tool')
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

  // A revoked or expired Supabase token comes back as a 401 tool error while
  // Composio still reports the account ACTIVE. Only reconnecting recovers from that.
  if (!result.successful && supabaseTokenRevoked(result.error))
    throw new AppError(
      403,
      'supabase_reconnect_required',
      'Supabase no longer accepts this connection; reconnect Supabase to continue',
    )
  if (!result.successful)
    throw new AppError(
      502,
      'supabase_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      `Supabase denied or could not complete this read (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
    )

  return { successful: true, data: result.data }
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
