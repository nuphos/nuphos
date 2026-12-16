import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'

import { TRELLO_READ_TOOL_SCHEMAS } from './trello-read-tools'
import { TRELLO_WRITE_TOOL_SCHEMAS } from './trello-write-tools'

import type { z } from 'zod'

// Composio Trello toolkit (docs.composio.dev/toolkits/trello), pinned so a new
// toolkit release cannot open extra tools or change allowed tool schemas.
const VERSION = '20261211_00'

const TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  ...TRELLO_READ_TOOL_SCHEMAS,
  ...TRELLO_WRITE_TOOL_SCHEMAS,
}

export const TRELLO_READ_TOOLS = new Set(Object.keys(TRELLO_READ_TOOL_SCHEMAS))
export const TRELLO_WRITE_TOOLS = new Set(Object.keys(TRELLO_WRITE_TOOL_SCHEMAS))
export const TRELLO_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))

export function trelloToolArguments(tool: string, args: Record<string, unknown>) {
  const parsed = TOOL_SCHEMAS[tool]?.safeParse(args)

  if (!parsed?.success)
    throw new AppError(400, 'trello_arguments_not_allowed', 'Unsupported Trello tool arguments')

  // Every input of the pinned Composio Trello tools is a string; numbers and booleans fail there.
  return Object.fromEntries(Object.entries(parsed.data).map(([key, value]) => [key, String(value)]))
}

function trelloAuthConfig(): Promise<string> {
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'trello_not_configured',
      'Trello connection is not configured on this server',
    )
  }

  return composioAuthConfigId('trello')
}

export async function trelloConnectLink(userId: string, callbackUrl: string) {
  const link = await composioRequest<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: await trelloAuthConfig(), user_id: userId, callback_url: callbackUrl },
  )

  if (
    typeof link.connected_account_id !== 'string' ||
    !/^ca_[A-Za-z0-9_-]+$/u.test(link.connected_account_id)
  )
    throw new AppError(502, 'trello_invalid_account', 'Invalid Trello connected account')
  let redirect: URL

  try {
    redirect = new URL(link.redirect_url)
  } catch {
    throw new AppError(502, 'trello_invalid_link', 'Invalid Trello connection link')
  }

  if (
    redirect.protocol !== 'https:' ||
    redirect.hostname !== 'connect.composio.dev' ||
    redirect.port ||
    redirect.username ||
    redirect.password
  ) {
    throw new AppError(502, 'trello_invalid_link', 'Invalid Trello connection link')
  }

  return { authorizeUrl: redirect.href, accountId: link.connected_account_id }
}

export async function verifyTrelloConnection(accountId: string, userId: string) {
  const account = await composioRequest<{
    user_id?: string
    status?: string
    toolkit?: { slug?: string }
    auth_config?: { id?: string }
  }>('GET', `/connected_accounts/${encodeURIComponent(accountId)}`)

  if (
    account.status !== 'ACTIVE' ||
    account.user_id !== userId ||
    account.toolkit?.slug !== 'trello' ||
    account.auth_config?.id !== (await trelloAuthConfig())
  ) {
    throw new AppError(
      403,
      'trello_reconnect_required',
      'Trello connection is inactive or does not match this authorization',
    )
  }
}

export async function executeTrelloTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
) {
  if (!TRELLO_TOOLS.has(tool))
    throw new AppError(400, 'trello_tool_not_allowed', 'Unsupported Trello tool')
  const toolArguments = trelloToolArguments(tool, args)

  await verifyTrelloConnection(accountId, userId)
  const result = await composioRequest<{ successful: boolean; data: unknown; log_id?: unknown }>(
    'POST',
    `/tools/execute/${tool}`,
    {
      connected_account_id: accountId,
      user_id: userId,
      arguments: toolArguments,
      version: VERSION,
    },
  )

  if (!result.successful)
    throw new AppError(
      502,
      'trello_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out:
      // it finds the exact failure in the Composio dashboard's logs.
      `Trello denied or could not complete this operation (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}). Do not automatically retry a write.`,
    )

  return { successful: true, data: result.data }
}
