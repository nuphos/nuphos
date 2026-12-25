import { Hono } from 'hono'

import { handleBindingAccess } from '@/lib/byos/access-routes'
import { parseObjectId } from '@/lib/objectid'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireGcpMemberAccess,
  requireGcpProject,
  requireTeamRole,
} from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { createRouter } from '@/routes/registry/router'

import { registerGcpCloudRunRoutes } from './cloud-run'
import { registerGcpComputeRoutes } from './compute'
import { handleFirebaseRoutes } from './firebase'
import { registerGcpCredentialRoutes, registerGkeKubeconfigRoute } from './credentials'
import { registerGcpMonitoringRoutes } from './monitoring'

import type { GcpProjectVariables } from '@/middleware/auth'

export const gcpProjectRouter = createRouter(
  '/teams/:teamId/gcp-projects/:projectId',
  new Hono<{ Variables: GcpProjectVariables }>(),
)

gcpProjectRouter.use(requireGcpProject())

handleBindingAccess(
  gcpProjectRouter,
  { get: 'teams.gcpProjects.access.list', put: 'teams.gcpProjects.access.put' },
  'gcpServiceAccounts',
  (c) => c.get('gcpBinding'),
)

gcpProjectRouter.handle(
  'teams.gcpProjects.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('gcpBinding'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const serviceAccountId = c.get('gcpBinding').id

    await disconnectBinding(c, teamId, 'gcpServiceAccounts', { id: serviceAccountId })

    return c.body(null, 204)
  },
)

gcpProjectRouter.use(requireGcpMemberAccess())

gcpProjectRouter.handle('teams.gcpProjects.get', (c) => {
  return c.json({
    serviceAccountId: c.get('gcpBinding').id.toHexString(),
    projectId: c.get('projectId'),
    serviceAccountEmail: c.get('serviceAccountEmail'),
  })
})

registerGcpComputeRoutes(gcpProjectRouter)
registerGcpMonitoringRoutes(gcpProjectRouter)
registerGcpCredentialRoutes(gcpProjectRouter)
registerGkeKubeconfigRoute(gcpProjectRouter)
registerGcpCloudRunRoutes(gcpProjectRouter)

const firebase = createRouter(
  '/teams/:teamId/gcp-projects/:projectId/firebase',
  new Hono<{ Variables: GcpProjectVariables }>(),
)

handleFirebaseRoutes(firebase, {
  project: 'teams.gcpFirebase.project',
  apps: 'teams.gcpFirebase.apps',
})
gcpProjectRouter.include(firebase)
