import { Hono } from 'hono'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { handleBindingAccess } from '@/lib/byos/access-routes'
import { invalidatePosthogAccessToken } from '@/lib/byos/posthog-tokens'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { zv } from '@/lib/validate'
import {
  disconnectBinding,
  requireCanDisconnect,
  requirePosthogIntegration,
  requirePosthogMemberAccess,
  requireTeamRole,
} from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import {
  discoverWithBinding,
  pickProjects,
  posthogPublicView,
  projectIdsSchema,
} from '@/routes/posthog-integrations/shared'
import { createRouter } from '@/routes/registry/router'

import type { PosthogIntegrationVariables } from '@/middleware/auth'

export const posthogIntegrationRouter = createRouter(
  '/teams/:teamId/posthog-integrations/:integrationId',
  new Hono<{ Variables: PosthogIntegrationVariables }>(),
)

posthogIntegrationRouter.use(requirePosthogIntegration())

function notBound(): AppError {
  return new AppError(404, 'posthog_integration_not_bound', 'PostHog integration not found')
}

posthogIntegrationRouter.handle('teams.posthogIntegrations.get', (c) =>
  c.json(posthogPublicView(c.get('posthogBinding'))),
)

posthogIntegrationRouter.handle(
  'teams.posthogIntegrations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('posthogAccess'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const bindingId = new ObjectId(c.get('posthogIntegrationId'))
    const result = await disconnectBinding(c, teamId, 'posthogIntegrations', { id: bindingId })

    if (result.modifiedCount === 0) throw notBound()
    invalidatePosthogAccessToken(teamId, bindingId)

    return c.body(null, 204)
  },
)

handleBindingAccess(
  posthogIntegrationRouter,
  { get: 'teams.posthogIntegrations.access.list', put: 'teams.posthogIntegrations.access.put' },
  'posthogIntegrations',
  (c) => c.get('posthogBinding'),
)

posthogIntegrationRouter.handle(
  'teams.posthogIntegrations.availableProjects.list',
  requireTeamRole('ADMINISTRATOR'),
  requirePosthogMemberAccess(),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const discovery = await discoverWithBinding(teamId, c.get('posthogBinding'))

    return c.json({ projects: discovery.projects })
  },
)

posthogIntegrationRouter.handle(
  'teams.posthogIntegrations.projects.put',
  requireTeamRole('ADMINISTRATOR'),
  requirePosthogMemberAccess(),
  zv('json', z.object({ projectIds: projectIdsSchema }).strict()),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = c.get('posthogBinding')
    const discovery = await discoverWithBinding(teamId, binding)
    const projects = pickProjects(discovery.projects, c.req.valid('json').projectIds)
    const res = await teamByosBindings().updateOne(
      { _id: teamId, 'posthogIntegrations.id': binding.id },
      { $set: { 'posthogIntegrations.$.projects': projects, updatedAt: new Date() } },
    )

    if (res.matchedCount === 0) throw notBound()

    return c.json(posthogPublicView({ ...binding, projects }))
  },
)
