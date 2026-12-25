import { z } from 'zod'

import { handleBindingAccess } from '@/lib/byos/access-routes'
import {
  invalidateAccessToken,
  getAccessTokenWithExpiry,
  listMergeRequests,
  listNamespaces,
  listPipelines,
  listProjects,
} from '@/lib/byos/gitlab'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import { disconnectBinding, requireCanDisconnect, requireTeamRole } from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { handleGitlabError, publicView } from '@/routes/gitlab-bindings/shared'

import type { GitlabBindingRouter } from '@/routes/gitlab-bindings/router'

const projectsQuerySchema = z.object({
  // Root namespace full path (first path segment), e.g. "my-group" or the
  // username for personal namespaces. Filters membership projects to that
  // top-level namespace.
  namespace: z.string().min(1).max(255).optional(),
})

const projectIdSchema = z.object({
  projectId: z.coerce.number().int().positive(),
})

const mrQuerySchema = z.object({
  state: z.enum(['opened', 'closed', 'merged', 'all']).default('opened'),
  per_page: z.coerce.number().int().min(1).max(100).default(30),
  page: z.coerce.number().int().min(1).default(1),
})

const pipelinesQuerySchema = z.object({
  per_page: z.coerce.number().int().min(1).max(100).default(30),
  page: z.coerce.number().int().min(1).default(1),
})

/** Disconnecting and the member list are the admin's, so they skip the member gate. */
export function registerGitlabBindingAdminRoutes(router: GitlabBindingRouter): void {
  router.handle(
    'teams.gitlabBindings.delete',
    requireTeamRole('ADMINISTRATOR'),
    requireCanDisconnect('gitlabBinding'),
    async (c) => {
      const teamId = parseObjectId(c.get('teamId'), 'teamId')
      const binding = c.get('gitlabBinding')

      await disconnectBinding(c, teamId, 'gitlabAccounts', { id: binding.id })
      invalidateAccessToken(teamId, binding.id)

      return c.body(null, 204)
    },
  )

  handleBindingAccess(
    router,
    { get: 'teams.gitlabBindings.access.list', put: 'teams.gitlabBindings.access.put' },
    'gitlabAccounts',
    (c) => c.get('gitlabBinding'),
  )
}

export function registerGitlabBindingScopedRoutes(router: GitlabBindingRouter): void {
  router.handle('teams.gitlabBindings.get', (c) => {
    const binding = c.get('gitlabBinding')

    return c.json(publicView(binding))
  })

  // Agent credential handout, mirroring github-installations /token: the
  // sandbox exchanges its NUPHOS_TOKEN for the binding's short-lived (~2 h,
  // auto-refreshed) OAuth access token and talks to GitLab directly.
  router.handle(
    'teams.gitlabBindings.token.list',
    requireTeamRole('ADMINISTRATOR', 'EDITOR'),
    async (c) => {
      const teamId = parseObjectId(c.get('teamId'), 'teamId')
      const binding = c.get('gitlabBinding')

      try {
        const { token, expiresAt } = await getAccessTokenWithExpiry(teamId, binding)

        if (expiresAt) c.header('X-Credentials-Expires-At', expiresAt.toISOString())
        // A reusable bearer token over GET must never be cached by intermediaries.
        c.header('Cache-Control', 'no-store, private')
        c.header('Pragma', 'no-cache')

        return c.json({
          token,
          expiresAt: expiresAt?.toISOString() ?? null,
          hostUrl: binding.hostUrl,
          username: binding.username,
          scope: binding.scope,
        })
      } catch (e) {
        handleGitlabError(e, 'Failed to obtain GitLab access token')
      }
    },
  )

  router.handle('teams.byTeamId.gitlabBindings.byBindingId.namespaces.list', async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = c.get('gitlabBinding')

    try {
      const namespaces = await listNamespaces(teamId, binding)

      return c.json({ namespaces })
    } catch (e) {
      handleGitlabError(e, 'Failed to list namespaces')
    }
  })

  router.handle(
    'teams.gitlabBindings.projects.list',
    zv('query', projectsQuerySchema),
    async (c) => {
      const teamId = parseObjectId(c.get('teamId'), 'teamId')
      const binding = c.get('gitlabBinding')
      const { namespace } = c.req.valid('query')

      try {
        const projects = await listProjects(teamId, binding, namespace)

        return c.json({ projects })
      } catch (e) {
        handleGitlabError(e, 'Failed to list projects')
      }
    },
  )

  router.handle(
    'teams.gitlabBindings.projects.mergeRequests.list',
    zv('param', projectIdSchema),
    zv('query', mrQuerySchema),
    async (c) => {
      const teamId = parseObjectId(c.get('teamId'), 'teamId')
      const binding = c.get('gitlabBinding')
      const { projectId } = c.req.valid('param')
      const { state, per_page, page } = c.req.valid('query')

      try {
        const mergeRequests = await listMergeRequests(
          teamId,
          binding,
          projectId,
          state,
          per_page,
          page,
        )

        return c.json({ mergeRequests })
      } catch (e) {
        handleGitlabError(e, 'Failed to list merge requests')
      }
    },
  )

  router.handle(
    'teams.gitlabBindings.projects.pipelines.list',
    zv('param', projectIdSchema),
    zv('query', pipelinesQuerySchema),
    async (c) => {
      const teamId = parseObjectId(c.get('teamId'), 'teamId')
      const binding = c.get('gitlabBinding')
      const { projectId } = c.req.valid('param')
      const { per_page, page } = c.req.valid('query')

      try {
        const pipelines = await listPipelines(teamId, binding, projectId, per_page, page)

        return c.json({ pipelines })
      } catch (e) {
        handleGitlabError(e, 'Failed to list pipelines')
      }
    },
  )
}
