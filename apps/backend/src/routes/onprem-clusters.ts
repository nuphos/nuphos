import { Hono } from 'hono'

import { registerOnpremEnrolmentRoutes } from '@/routes/onprem-clusters/enrolment'
import { registerOnpremStatusRoutes } from '@/routes/onprem-clusters/status'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'

/**
 * Enrolment for Kubernetes clusters that only exist inside a customer's network.
 * There is no cloud API to call and nothing to enumerate: they hand us a
 * kubeconfig whose server address is internal, we hand them a token and a
 * manifest for the outbound-only agent pod (apps/kube-relay-agent), and every
 * request afterwards goes through the relay's CONNECT proxy.
 */
const router = createRouter(
  '/teams/:teamId/onprem-clusters',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

registerOnpremEnrolmentRoutes(router)
registerOnpremStatusRoutes(router)

export const onpremClustersRoutes = router.mount()
