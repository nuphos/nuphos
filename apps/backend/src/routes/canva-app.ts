import { Hono } from 'hono'

import { executeCanvaTool, forgetCanvaSession } from '@/lib/byos/canva'
import { finishConnectorOAuth } from '@/lib/connector-oauth'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import { canvaPendingOAuth } from '@/models'
import { persistCanvaBinding } from '@/routes/canva-integrations'
import { createRouter } from '@/routes/registry/router'

const router = createRouter('/canva-app', new Hono())

/** The Canva account that authorized the grant, from CANVA_WHO_AM_I through Composio. */
export function canvaUser(data: unknown): { handle: string; email: string | null } {
  const body = (data ?? {}) as { data?: unknown; display_name?: unknown }
  const me = (body.data ?? body) as { user_id?: unknown; display_name?: unknown }

  if (typeof me.user_id !== 'string' || !me.user_id)
    throw new AppError(502, 'canva_invalid_profile', 'Canva profile is unavailable')
  const name = [me.display_name, body.display_name].find((n) => typeof n === 'string' && n)

  // Canva's profile has no email; the display name is what tells accounts apart.
  return { handle: typeof name === 'string' ? name : me.user_id, email: null }
}

router.handle('canvaApp.setup.list', async (c) => {
  const state = c.req.query('state') ?? ''
  const back = (params: Record<string, string>) =>
    desktopCallbackResponse(c, 'nuphos://canva-callback', { state, ...params })

  if (!/^[a-f0-9]{48}$/iu.test(state)) return back({ error: 'invalid_state' })
  const pending = await canvaPendingOAuth().findOneAndDelete({ _id: state })

  if (!pending) return back({ error: 'expired_state' })
  const fail = async (error: string) => {
    forgetCanvaSession(pending.composioAccountId)
    await deleteComposioAccount(pending.composioAccountId).catch((cause: unknown) => {
      logError('canva.pending_connection_cleanup_failed', cause)
    })

    return back({ error })
  }

  if (pending.expiresAt.getTime() < Date.now()) return fail('expired_state')
  if (c.req.query('status') !== 'success') return fail('access_denied')
  try {
    const userId = composioUserId(pending.teamId.toHexString(), pending.requesterUserId)
    const profile = await executeCanvaTool(pending.composioAccountId, userId, 'CANVA_WHO_AM_I', {})
    const user = canvaUser(profile.data)

    return back(
      await finishConnectorOAuth({
        provider: 'canva',
        defer: true,
        state,
        teamId: pending.teamId,
        requesterUserId: pending.requesterUserId,
        share: pending.share,
        draft: {
          handle: user.handle,
          email: user.email,
          authorizedBy: pending.requesterUserId,
          composioAccountId: pending.composioAccountId,
          composioUserId: userId,
        },
        persist: persistCanvaBinding,
      }),
    )
  } catch {
    return fail('canva_connection_failed')
  }
})

export const canvaAppRoutes = router.mount()
