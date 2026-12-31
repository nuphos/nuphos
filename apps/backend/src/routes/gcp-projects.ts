import { Hono } from 'hono'

import { registerGcpBindingRoutes } from '@/routes/gcp-projects/bindings'
import { gcpProjectRouter } from '@/routes/gcp-projects/project-scoped'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'

export { gcpProjectsView } from '@/routes/gcp-projects/bindings'

const router = createRouter(
  '/teams/:teamId/gcp-projects',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

registerGcpBindingRoutes(router)

router.include(gcpProjectRouter)

export const gcpProjectsRoutes = router.mount()
