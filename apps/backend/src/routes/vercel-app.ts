import { Hono } from 'hono'

import { executeVercelTool } from '@/lib/byos/vercel'
import { finishConnectorOAuth } from '@/lib/connector-oauth'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import { vercelPendingOAuth } from '@/models'
import { persistVercelBinding } from '@/routes/vercel-integrations'

export const vercelAppRoutes = new Hono()

/** The Vercel account that authorized the grant, from GET /v2/user through Composio. */
export function vercelUser(data: unknown): { handle: string; email: string | null } {
  const body = (data ?? {}) as { user?: unknown }
  const me = (body.user ?? body) as { id?: unknown; username?: unknown; email?: unknown }

  if (typeof me.id !== 'string' || !me.id)
    throw new AppError(502, 'vercel_invalid_profile', 'Vercel profile is unavailable')

  return {
    handle: typeof me.username === 'string' && me.username ? me.username : me.id,
    email: typeof me.email === 'string' && me.email ? me.email : null,
  }
}

vercelAppRoutes.get('/setup', async (c) => {
  const state = c.req.query('state') ?? ''
  const back = (params: Record<string, string>) =>
    desktopCallbackResponse(c, 'nuphos://vercel-callback', { state, ...params })

  if (!/^[a-f0-9]{48}$/iu.test(state)) return back({ error: 'invalid_state' })
  const pending = await vercelPendingOAuth().findOneAndDelete({ _id: state })

  if (!pending) return back({ error: 'expired_state' })
  const fail = async (error: string) => {
    await deleteComposioAccount(pending.composioAccountId).catch((cause: unknown) => {
      logError('vercel.pending_connection_cleanup_failed', cause)
    })

    return back({ error })
  }

  if (pending.expiresAt.getTime() < Date.now()) return fail('expired_state')
  if (c.req.query('status') !== 'success') return fail('access_denied')
  try {
    const userId = composioUserId(pending.teamId.toHexString(), pending.requesterUserId)
    const profile = await executeVercelTool(
      pending.composioAccountId,
      userId,
      'VERCEL_GET_AUTH_USER',
      {},
    )
    const user = vercelUser(profile.data)

    return back(
      await finishConnectorOAuth({
        provider: 'vercel',
        defer: true,
        state,
        teamId: pending.teamId,
        requesterUserId: pending.requesterUserId,
        share: pending.share,
        draft: {
          ...(pending.writeConsent && { writeEnabled: true }),
          handle: user.handle,
          email: user.email,
          authorizedBy: pending.requesterUserId,
          composioAccountId: pending.composioAccountId,
          composioUserId: userId,
        },
        persist: persistVercelBinding,
      }),
    )
  } catch {
    return fail('vercel_connection_failed')
  }
})
