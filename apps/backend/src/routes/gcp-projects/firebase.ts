import { z } from 'zod'

import { handleFor } from './handle'

import type { GcpProjectVariables } from '@/middleware/auth'
import type { Router, RouteIdUnder } from '@/routes/registry/router'
import type { RoutePath } from '@/routes/registry/types'

import { firebaseGet } from '@/lib/byos/gcp-firebase'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'

/** The Firebase routes, served under a team's own path and under an agent session's. */
export function handleFirebaseRoutes<P extends RoutePath>(
  router: Router<P, { Variables: GcpProjectVariables }>,
  ids: { project: RouteIdUnder<P>; apps: RouteIdUnder<P> },
): void {
  router.use(async (c, next) => {
    if (c.get('gcpBinding').purpose === 'permission-admin') {
      throw new AppError(
        403,
        'permission_admin_no_firebase_access',
        'Use an ordinary GCP service account for Firebase.',
      )
    }
    await next()
  })
  router.handle(ids.project, async (c) => c.json(await firebaseGet(handleFor(c), 'project')))
  router.handle(
    ids.apps,
    zv('query', z.object({ pageToken: z.string().max(4096).optional() })),
    async (c) => {
      return c.json(await firebaseGet(handleFor(c), 'apps', c.req.valid('query').pageToken))
    },
  )
}
