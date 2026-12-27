import { Hono } from 'hono'

import { executeTrelloTool } from '@/lib/byos/trello'
import { finishConnectorOAuth } from '@/lib/connector-oauth'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { composioUserId, deleteComposioAccount } from '@/lib/personal-credentials/composio'
import { trelloPendingOAuth } from '@/models'
import { createRouter } from '@/routes/registry/router'
import { persistTrelloBinding } from '@/routes/trello-integrations'

const router = createRouter('/trello-app', new Hono())

router.handle('trelloApp.setup.list', async (c) => {
  const state = c.req.query('state') ?? ''
  const back = (params: Record<string, string>) =>
    desktopCallbackResponse(c, 'nuphos://trello-callback', { state, ...params })

  if (!/^[a-f0-9]{48}$/iu.test(state)) return back({ error: 'invalid_state' })
  const pending = await trelloPendingOAuth().findOneAndDelete({ _id: state })

  if (!pending) return back({ error: 'expired_state' })
  const fail = async (error: string) => {
    await deleteComposioAccount(pending.composioAccountId).catch((cause: unknown) => {
      logError('trello.pending_connection_cleanup_failed', cause)
    })

    return back({ error })
  }

  if (pending.expiresAt.getTime() < Date.now()) return fail('expired_state')
  if (c.req.query('status') !== 'success') return fail('access_denied')
  try {
    const userId = composioUserId(pending.teamId.toHexString(), pending.requesterUserId)
    const profile = await executeTrelloTool(
      pending.composioAccountId,
      userId,
      'TRELLO_GET_MEMBERS_BY_ID_MEMBER',
      { idMember: 'me' },
    )
    const member = profile.data as { id?: unknown; username?: unknown }

    if (
      typeof member.id !== 'string' ||
      !member.id ||
      typeof member.username !== 'string' ||
      !member.username
    )
      throw new AppError(502, 'trello_invalid_profile', 'Trello profile is unavailable')

    return back(
      await finishConnectorOAuth({
        provider: 'trello',
        defer: true,
        state,
        teamId: pending.teamId,
        requesterUserId: pending.requesterUserId,
        share: pending.share,
        draft: {
          memberId: member.id,
          username: member.username,
          authorizedBy: pending.requesterUserId,
          composioAccountId: pending.composioAccountId,
          composioUserId: userId,
        },
        persist: persistTrelloBinding,
      }),
    )
  } catch {
    return fail('trello_connection_failed')
  }
})

export const trelloAppRoutes = router.mount()
