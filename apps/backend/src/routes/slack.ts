import { Hono } from 'hono'

import { createRouter } from '@/routes/registry/router'
import { registerSlackCommandRoutes } from '@/routes/slack/commands'
import { registerSlackEventRoutes } from '@/routes/slack/events'
import { registerSlackInteractionRoutes } from '@/routes/slack/interactions'
import { registerSlackMappingRoutes } from '@/routes/slack/mappings'
import { registerSlackUserMappingRoutes } from '@/routes/slack/user-mappings'

import type { AuthVariables } from '@/middleware/auth'

const router = createRouter('/slack', new Hono<{ Variables: AuthVariables }>())

registerSlackCommandRoutes(router)
registerSlackEventRoutes(router)
registerSlackInteractionRoutes(router)
registerSlackMappingRoutes(router, 'slack')
registerSlackUserMappingRoutes(router)

export { handleAppMention } from '@/routes/slack/mention'
export { beginNuphosSlackTurn } from '@/routes/slack/nuphos-turn'
export type { NuphosSlackTurnDelivery, NuphosSlackTurnOutcome } from '@/routes/slack/nuphos-turn'
export { handlePermissionGrantInteraction } from '@/routes/slack/permission-decide'
export { handleToolApprovalInteraction } from '@/routes/slack/tool-approval-decide'
export { handleThreadMessage } from '@/routes/slack/thread-message'

export const slackRoutes = router.mount()
