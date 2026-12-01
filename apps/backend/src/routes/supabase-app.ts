import { Hono } from 'hono'

import { executeSupabaseTool } from '@/lib/byos/supabase'
import { finishConnectorOAuth } from '@/lib/connector-oauth'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import { supabasePendingOAuth } from '@/models'
import { persistSupabaseBinding } from '@/routes/supabase-integrations'

export const supabaseAppRoutes = new Hono()

/** The Supabase account the grant belongs to, from GET /v1/profile through Composio. */
export function supabaseUser(data: unknown): { id: string; handle: string; email: string | null } {
  const me = (data ?? {}) as {
    gotrue_id?: unknown
    id?: unknown
    username?: unknown
    primary_email?: unknown
  }
  const id = [me.gotrue_id, me.id].find((v) => typeof v === 'string' && v) as string | undefined
  const email = typeof me.primary_email === 'string' && me.primary_email ? me.primary_email : null

  if (!id) throw new AppError(502, 'supabase_invalid_profile', 'Supabase profile is unavailable')

  return {
    id,
    handle: typeof me.username === 'string' && me.username ? me.username : (email ?? id),
    email,
  }
}

supabaseAppRoutes.get('/setup', async (c) => {
  const state = c.req.query('state') ?? ''
  const back = (params: Record<string, string>) =>
    desktopCallbackResponse(c, 'nuphos://supabase-callback', { state, ...params })

  if (!/^[a-f0-9]{48}$/iu.test(state)) return back({ error: 'invalid_state' })
  const pending = await supabasePendingOAuth().findOneAndDelete({ _id: state })

  if (!pending) return back({ error: 'expired_state' })
  const fail = async (error: string) => {
    await deleteComposioAccount(pending.composioAccountId).catch((cause: unknown) => {
      logError('supabase.pending_connection_cleanup_failed', cause)
    })

    return back({ error })
  }

  if (pending.expiresAt.getTime() < Date.now()) return fail('expired_state')
  if (c.req.query('status') !== 'success') return fail('access_denied')
  try {
    const userId = composioUserId(pending.teamId.toHexString(), pending.requesterUserId)
    const profile = await executeSupabaseTool(
      pending.composioAccountId,
      userId,
      'SUPABASE_GET_PROFILE',
      {},
    )
    const user = supabaseUser(profile.data)

    return back(
      await finishConnectorOAuth({
        provider: 'supabase',
        defer: true,
        state,
        teamId: pending.teamId,
        requesterUserId: pending.requesterUserId,
        share: pending.share,
        draft: {
          supabaseUserId: user.id,
          handle: user.handle,
          email: user.email,
          authorizedBy: pending.requesterUserId,
          composioAccountId: pending.composioAccountId,
          composioUserId: userId,
        },
        persist: persistSupabaseBinding,
      }),
    )
  } catch {
    return fail('supabase_connection_failed')
  }
})
