import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import { FIGMA_READ_TOOL_SCHEMAS } from './figma-read-tools'
import { FIGMA_WRITE_TOOL_SCHEMAS } from './figma-write-tools'

import type { FigmaIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'
import type { z } from 'zod'

// Composio Figma toolkit (docs.composio.dev/toolkits/figma), pinned so a new
// toolkit release cannot open extra tools or change allowed tool schemas.
const VERSION = '20261101_00'

const TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  ...FIGMA_READ_TOOL_SCHEMAS,
  ...FIGMA_WRITE_TOOL_SCHEMAS,
}

export const FIGMA_READ_TOOLS = new Set(Object.keys(FIGMA_READ_TOOL_SCHEMAS))
export const FIGMA_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))
/** Forwarded tools that change something in Figma: a failure may still have landed. */
export const FIGMA_WRITE_TOOLS = new Set(Object.keys(FIGMA_WRITE_TOOL_SCHEMAS))

export function figmaToolArguments(tool: string, args: Record<string, unknown>) {
  const parsed = TOOL_SCHEMAS[tool]?.safeParse(args)

  if (!parsed?.success)
    throw new AppError(400, 'figma_arguments_not_allowed', 'Unsupported Figma tool arguments')

  return parsed.data
}

function figmaAuthConfig(): Promise<string> {
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'figma_not_configured',
      'Figma connection is not configured on this server',
    )
  }

  return composioAuthConfigId('figma')
}

export async function figmaConnectLink(userId: string, callbackUrl: string) {
  const link = await composioRequest<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: await figmaAuthConfig(), user_id: userId, callback_url: callbackUrl },
  )

  if (
    typeof link.connected_account_id !== 'string' ||
    !/^ca_[A-Za-z0-9_-]+$/u.test(link.connected_account_id)
  )
    throw new AppError(502, 'figma_invalid_account', 'Invalid Figma connected account')
  let redirect: URL

  try {
    redirect = new URL(link.redirect_url)
  } catch {
    throw new AppError(502, 'figma_invalid_link', 'Invalid Figma connection link')
  }

  if (
    redirect.protocol !== 'https:' ||
    redirect.hostname !== 'connect.composio.dev' ||
    redirect.port ||
    redirect.username ||
    redirect.password
  ) {
    throw new AppError(502, 'figma_invalid_link', 'Invalid Figma connection link')
  }

  return { authorizeUrl: redirect.href, accountId: link.connected_account_id }
}

export async function verifyFigmaConnection(accountId: string, userId: string) {
  const account = await composioRequest<{
    user_id?: string
    status?: string
    toolkit?: { slug?: string }
    auth_config?: { id?: string }
  }>('GET', `/connected_accounts/${encodeURIComponent(accountId)}`)

  if (
    account.status !== 'ACTIVE' ||
    account.user_id !== userId ||
    account.toolkit?.slug !== 'figma' ||
    account.auth_config?.id !== (await figmaAuthConfig())
  ) {
    throw new AppError(
      403,
      'figma_reconnect_required',
      'Figma connection is inactive or does not match this authorization',
    )
  }
}

/** Composio's tool error for a revoked or expired token: `{"status":401,"err":"Invalid token"}`. */
export function figmaTokenRevoked(error: unknown): boolean {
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

export async function executeFigmaTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
) {
  if (!FIGMA_TOOLS.has(tool))
    throw new AppError(400, 'figma_tool_not_allowed', 'Unsupported Figma tool')
  const toolArguments = figmaToolArguments(tool, args)

  await verifyFigmaConnection(accountId, userId)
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

  // Figma keeps one token per app and user: approving the app again, even in an
  // attempt that was then cancelled, revokes the earlier token while Composio
  // still reports the account ACTIVE. Only reconnecting recovers from that.
  if (!result.successful && figmaTokenRevoked(result.error))
    throw new AppError(
      403,
      'figma_reconnect_required',
      'Figma no longer accepts this connection; reconnect Figma to continue',
    )
  if (!result.successful)
    throw new AppError(
      502,
      'figma_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      // A failed write may still have landed in the file, so write tools warn not to retry.
      `Figma denied or could not complete this call (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).${
        FIGMA_WRITE_TOOLS.has(tool) ? ' Do not automatically retry a write.' : ''
      }`,
    )

  return { successful: true, data: result.data }
}

export async function findFigmaIntegration(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<FigmaIntegrationBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { figmaIntegrations: 1 } },
  )

  return (doc?.figmaIntegrations ?? []).find((b) => b.id.equals(bindingId)) ?? null
}
