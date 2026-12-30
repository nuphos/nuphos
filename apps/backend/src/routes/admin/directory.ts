import { ObjectId } from 'mongodb'

import { deleteTeamWithBoxes } from '@/lib/agent/devices/box-delete'
import { stopTeamTurns } from '@/lib/agent/devices/revoked-turns'
import { fetchDirectoryTeams, fetchDirectoryUsers } from '@/lib/agent/directory'
import { AppError } from '@/lib/errors'
import {
  deleteTeamForAdmin,
  getTeamForAdmin,
  getUserForAdmin,
  listTeamsForAdmin,
  listUsersForAdmin,
  searchTeamsDirectory,
  searchUsersDirectory,
} from '@/lib/identity'
import { resetMfaForSupport } from '@/lib/identity/mfa'
import { logEvent } from '@/lib/observability'
import { cleanQuery, parseLimit, splitIdList } from '@/routes/admin/helpers'

import type { AdminRouter } from '@/routes/admin/auth'

export function registerAdminDirectoryRoutes(router: AdminRouter) {
  router.handle('admin.directory.users.list', async (c) => {
    return c.json(
      await listUsersForAdmin({
        limit: parseLimit(c.req.query('limit')),
        cursor: cleanQuery(c.req.query('cursor')),
        q: cleanQuery(c.req.query('q')),
      }),
    )
  })

  router.handle('admin.directory.teams.list', async (c) => {
    return c.json(
      await listTeamsForAdmin({
        limit: parseLimit(c.req.query('limit')),
        cursor: cleanQuery(c.req.query('cursor')),
        q: cleanQuery(c.req.query('q')),
      }),
    )
  })

  router.handle('admin.directory.users.get', async (c) => {
    const result = await getUserForAdmin(c.req.param('id'))

    if (!result) throw new AppError(404, 'not_found', 'User not found')

    return c.json(result)
  })

  router.handle('admin.directory.teams.get', async (c) => {
    const result = await getTeamForAdmin(c.req.param('id'))

    if (!result) throw new AppError(404, 'not_found', 'Team not found')

    return c.json(result)
  })

  // Support, after confirming who is asking: the user lost both their
  // authenticator and their recovery codes.
  router.handle('admin.directory.users.mfaReset.create', async (c) => {
    const userId = c.req.param('id').toLowerCase()

    if (!ObjectId.isValid(userId)) throw new AppError(404, 'not_found', 'User not found')
    const reset = await resetMfaForSupport(userId)

    logEvent('warn', 'admin.user.mfa_reset', {
      user_id: userId,
      admin_user_id: c.get('adminUserId'),
      reset,
    })

    return c.json({ reset })
  })

  router.handle('admin.directory.teams.delete', async (c) => {
    // Boxes store the id in lowercase and are matched exactly; the team is found in either case.
    const teamId = c.req.param('id').toLowerCase()
    const result = await deleteTeamWithBoxes(teamId, () =>
      deleteTeamForAdmin(teamId, stopTeamTurns),
    )

    if (result === 'team_not_found') {
      throw new AppError(404, 'not_found', 'Team not found')
    }
    logEvent('warn', 'admin.team.delete', {
      team_id: teamId,
      admin_user_id: c.get('adminUserId'),
    })

    return c.body(null, 204)
  })

  router.handle('admin.agent.directory.search.list', async (c) => {
    const type = c.req.query('type') === 'team' ? 'team' : 'user'
    const q = cleanQuery(c.req.query('q'))

    if (!q || q.length < 2) return c.json({ type, results: [] })
    const results = type === 'team' ? await searchTeamsDirectory(q) : await searchUsersDirectory(q)

    return c.json({ type, results })
  })

  router.handle('admin.agent.directory.list', async (c) => {
    const userIds = splitIdList(c.req.query('userIds'))
    const teamIds = splitIdList(c.req.query('teamIds'))
    const [users, teams] = await Promise.all([
      fetchDirectoryUsers(userIds),
      fetchDirectoryTeams(teamIds),
    ])

    return c.json({ users, teams })
  })
}
