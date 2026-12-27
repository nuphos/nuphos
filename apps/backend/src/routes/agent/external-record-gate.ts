import { getConversationBySessionId } from '@/lib/agent/db'
import { AppError } from '@/lib/errors'

import type { AuthVariables } from '@/middleware/auth'
import type { MiddlewareHandler } from 'hono'

/**
 * External records are not Nuphos conversations, so conversation routes answer as if they are
 * not there. A Bot's own token still reads and posts its channel here.
 */
export const refuseExternalRecord: MiddlewareHandler<{ Variables: AuthVariables }> = async (
  c,
  next,
) => {
  const sessionId = c.req.param('sessionId')

  if (
    sessionId &&
    !c.get('cliToken')?.botSessionId &&
    (await getConversationBySessionId(sessionId))?.external
  ) {
    throw new AppError(404, 'not_found', 'Conversation not found')
  }
  await next()
}
