import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { CanvaIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Every Canva tool of the Composio toolkit (docs.composio.dev/toolkits/canva) is
// available. Canva enforces what the scopes the user granted allow.
const TOOL_SLUG = /^CANVA_[A-Z0-9_]{1,100}$/u
// Grant-level tools act on the shared OAuth grant instead of a design: revoking it would cut
// every member off, and a token exchange would hand Canva tokens to the agent. They are
// refused here because the skill's request not to call them is only a prompt.
const GRANT_TOOL_SLUG = /OAUTH|TOKEN/u

function canvaAuthConfig(): Promise<string> {
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'canva_not_configured',
      'Canva connection is not configured on this server',
    )
  }

  return composioAuthConfigId('canva')
}

export async function canvaConnectLink(userId: string, callbackUrl: string) {
  const link = await composioRequest<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: await canvaAuthConfig(), user_id: userId, callback_url: callbackUrl },
  )

  if (
    typeof link.connected_account_id !== 'string' ||
    !/^ca_[A-Za-z0-9_-]+$/u.test(link.connected_account_id)
  )
    throw new AppError(502, 'canva_invalid_account', 'Invalid Canva connected account')
  let redirect: URL

  try {
    redirect = new URL(link.redirect_url)
  } catch {
    throw new AppError(502, 'canva_invalid_link', 'Invalid Canva connection link')
  }

  if (
    redirect.protocol !== 'https:' ||
    redirect.hostname !== 'connect.composio.dev' ||
    redirect.port ||
    redirect.username ||
    redirect.password
  ) {
    throw new AppError(502, 'canva_invalid_link', 'Invalid Canva connection link')
  }

  return { authorizeUrl: redirect.href, accountId: link.connected_account_id }
}

export async function verifyCanvaConnection(accountId: string, userId: string) {
  const account = await composioRequest<{
    user_id?: string
    status?: string
    toolkit?: { slug?: string }
    auth_config?: { id?: string }
  }>('GET', `/connected_accounts/${encodeURIComponent(accountId)}`)

  if (
    account.status !== 'ACTIVE' ||
    account.user_id !== userId ||
    account.toolkit?.slug !== 'canva' ||
    account.auth_config?.id !== (await canvaAuthConfig())
  ) {
    throw new AppError(
      403,
      'canva_reconnect_required',
      'Canva connection is inactive or does not match this authorization',
    )
  }
}

type ComposioSession = { session_id: string }
type SessionResult = {
  result_type?: string
  data?: unknown
  error?: unknown
  log_id?: unknown
}

// A session is scoped to one user and pinned to one connected account. Composio keeps it on
// the server without expiry, so it is created once per account and reused, not once per call.
// Each backend replica keeps its own sessions, so another replica may still hold an entry for an
// account that was disconnected here; it is harmless because every call is checked against the
// binding first.
const sessions = new Map<string, Promise<string>>()

function canvaSession(accountId: string, userId: string): Promise<string> {
  let id = sessions.get(accountId)

  if (!id) {
    id = composioRequest<ComposioSession>('POST', '/tool_router/session', {
      user_id: userId,
      toolkits: { enable: ['canva'] },
      connected_accounts: { canva: [accountId] },
    }).then((session) => session.session_id)
    id.catch(() => sessions.delete(accountId))
    sessions.set(accountId, id)
  }

  return id
}

/** Drops the cached session of a connected account that was disconnected or never completed. */
export function forgetCanvaSession(accountId: string) {
  sessions.delete(accountId)
}

/** Test seam: forget cached sessions. */
export function clearCanvaSessions() {
  sessions.clear()
}

async function runInSession(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  retry = true,
): Promise<SessionResult> {
  const session = await canvaSession(accountId, userId)

  try {
    return await composioRequest<SessionResult>(
      'POST',
      `/tool_router/session/${encodeURIComponent(session)}/execute`,
      { tool_slug: tool, arguments: args },
    )
  } catch (error) {
    // The session is gone on Composio's side (deleted, or the project changed): make a new one.
    if (
      retry &&
      error instanceof AppError &&
      (error.details as { upstreamStatus?: number } | undefined)?.upstreamStatus === 404
    ) {
      sessions.delete(accountId)

      return runInSession(accountId, userId, tool, args, false)
    }
    throw error
  }
}

function canvaTokenRevoked(result: SessionResult): boolean {
  const status = (result.data as { status_code?: unknown } | null | undefined)?.status_code

  return status === 401 || String(result.error).includes('revoked_access_token')
}

export async function executeCanvaTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
) {
  if (!TOOL_SLUG.test(tool)) throw new AppError(400, 'canva_invalid_tool', 'Invalid Canva tool')
  if (GRANT_TOOL_SLUG.test(tool)) {
    throw new AppError(
      403,
      'canva_tool_not_allowed',
      'This Canva tool manages the connection itself and is not available to agents',
    )
  }

  await verifyCanvaConnection(accountId, userId)
  const result = await runInSession(accountId, userId, tool, args)

  // Canva answers 401 revoked_access_token for a revoked grant while Composio still lists the
  // account ACTIVE, so only reconnecting recovers from it.
  if (result.result_type !== 'completed' && canvaTokenRevoked(result)) {
    throw new AppError(
      403,
      'canva_reconnect_required',
      'Canva access was revoked or expired. Reconnect Canva to continue.',
    )
  }

  if (result.result_type !== 'completed') {
    throw new AppError(
      502,
      'canva_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      `Canva denied or could not complete this call (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
    )
  }

  return { successful: true, data: result.data }
}

export async function findCanvaIntegration(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<CanvaIntegrationBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { canvaIntegrations: 1 } },
  )

  return (doc?.canvaIntegrations ?? []).find((b) => b.id.equals(bindingId)) ?? null
}
