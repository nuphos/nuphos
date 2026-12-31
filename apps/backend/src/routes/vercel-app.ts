import { Hono } from 'hono'

import { vercelRestCall } from '@/lib/byos/vercel-rest'
import { exchangeVercelCode } from '@/lib/byos/vercel-token'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { finishConnectorOAuth } from '@/lib/connector-oauth'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { vercelPendingOAuth } from '@/models'
import { createRouter } from '@/routes/registry/router'
import { persistVercelBinding } from '@/routes/vercel-integrations'

const router = createRouter('/vercel-app', new Hono())

/** The Vercel account that authorized the grant, from GET /v2/user. */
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

router.handle('vercelApp.setup.list', async (c) => {
  const state = c.req.query('state') ?? ''
  const back = (params: Record<string, string>) =>
    desktopCallbackResponse(c, 'nuphos://vercel-callback', { state, ...params })

  if (!/^[a-f0-9]{48}$/iu.test(state)) return back({ error: 'invalid_state' })
  const pending = await vercelPendingOAuth().findOneAndDelete({ _id: state })

  if (!pending) return back({ error: 'expired_state' })
  const code = c.req.query('code')

  if (pending.expiresAt.getTime() < Date.now()) return back({ error: 'expired_state' })
  if (!code) return back({ error: 'access_denied' })
  try {
    // The redirect URI must match the one registered with the integration, so it carries no state.
    const { installationId } = await exchangeVercelCode(
      code,
      new URL('/vercel-app/setup', publicBackendUrl()).href,
    )
    const user = vercelUser(await vercelRestCall(installationId, 'VERCEL_GET_AUTH_USER', {}))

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
          installationId,
        },
        persist: persistVercelBinding,
      }),
    )
  } catch {
    return back({ error: 'vercel_connection_failed' })
  }
})

export const vercelAppRoutes = router.mount()
