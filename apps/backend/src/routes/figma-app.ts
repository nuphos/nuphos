import { Hono } from 'hono'

import { executeFigmaTool } from '@/lib/byos/figma'
import { finishConnectorOAuth } from '@/lib/connector-oauth'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import { figmaPendingOAuth } from '@/models'
import { persistFigmaBinding } from '@/routes/figma-integrations'
import { createRouter } from '@/routes/registry/router'

const router = createRouter('/figma-app', new Hono())

/** The Figma account the grant belongs to, from GET /v1/me through Composio. */
export function figmaUser(data: unknown): { id: string; handle: string; email: string | null } {
  const me = (data ?? {}) as { id?: unknown; handle?: unknown; email?: unknown }

  if (typeof me.id !== 'string' || !me.id)
    throw new AppError(502, 'figma_invalid_profile', 'Figma profile is unavailable')

  return {
    id: me.id,
    handle: typeof me.handle === 'string' && me.handle ? me.handle : me.id,
    email: typeof me.email === 'string' && me.email ? me.email : null,
  }
}

router.handle('figmaApp.setup.list', async (c) => {
  const state = c.req.query('state') ?? ''
  const back = (params: Record<string, string>) =>
    desktopCallbackResponse(c, 'nuphos://figma-callback', { state, ...params })

  if (!/^[a-f0-9]{48}$/iu.test(state)) return back({ error: 'invalid_state' })
  const pending = await figmaPendingOAuth().findOneAndDelete({ _id: state })

  if (!pending) return back({ error: 'expired_state' })
  const fail = async (error: string) => {
    await deleteComposioAccount(pending.composioAccountId).catch((cause: unknown) => {
      logError('figma.pending_connection_cleanup_failed', cause)
    })

    return back({ error })
  }

  if (pending.expiresAt.getTime() < Date.now()) return fail('expired_state')
  if (c.req.query('status') !== 'success') return fail('access_denied')
  try {
    const userId = composioUserId(pending.teamId.toHexString(), pending.requesterUserId)
    const profile = await executeFigmaTool(
      pending.composioAccountId,
      userId,
      'FIGMA_GET_CURRENT_USER',
      {},
    )
    const user = figmaUser(profile.data)

    return back(
      await finishConnectorOAuth({
        provider: 'figma',
        defer: true,
        state,
        teamId: pending.teamId,
        requesterUserId: pending.requesterUserId,
        share: pending.share,
        draft: {
          figmaUserId: user.id,
          handle: user.handle,
          email: user.email,
          authorizedBy: pending.requesterUserId,
          composioAccountId: pending.composioAccountId,
          composioUserId: userId,
        },
        persist: persistFigmaBinding,
      }),
    )
  } catch {
    return fail('figma_connection_failed')
  }
})

export const figmaAppRoutes = router.mount()
