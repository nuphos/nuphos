import { Hono } from 'hono'

import { executeSupabaseTool } from '@/lib/byos/supabase'
import { finishConnectorOAuth } from '@/lib/connector-oauth'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import { supabasePendingOAuth } from '@/models'
import { createRouter } from '@/routes/registry/router'
import { persistSupabaseBinding } from '@/routes/supabase-integrations'

const router = createRouter('/supabase-app', new Hono())

/**
 * The organization the grant covers. A Supabase OAuth grant is scoped to the one organization
 * picked on consent, and GET /v1/profile refuses OAuth tokens, so the organization is the identity.
 */
export function supabaseOrganization(data: unknown): { id: string; name: string } {
  const orgs = (data as { details?: unknown } | null)?.details
  const org = (Array.isArray(orgs) && orgs.length === 1 ? orgs[0] : {}) as {
    id?: unknown
    name?: unknown
  }

  if (typeof org.id !== 'string' || !org.id)
    throw new AppError(502, 'supabase_invalid_organization', 'Supabase organization is unavailable')

  return { id: org.id, name: typeof org.name === 'string' && org.name ? org.name : org.id }
}

router.handle('supabaseApp.setup.list', async (c) => {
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
    const orgs = await executeSupabaseTool(
      pending.composioAccountId,
      userId,
      'SUPABASE_LIST_ALL_ORGANIZATIONS',
      {},
    )
    const org = supabaseOrganization(orgs.data)

    return back(
      await finishConnectorOAuth({
        provider: 'supabase',
        defer: true,
        state,
        teamId: pending.teamId,
        requesterUserId: pending.requesterUserId,
        share: pending.share,
        draft: {
          ...(pending.writeConsent && { writeEnabled: true }),
          supabaseOrgId: org.id,
          handle: org.name,
          email: null,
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

export const supabaseAppRoutes = router.mount()
