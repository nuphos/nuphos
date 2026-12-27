import { Hono } from 'hono'

import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

import { AppError } from '@/lib/errors'
import {
  listUserSessions,
  revokeOtherUserSessions,
  revokeUserSession,
} from '@/lib/identity/sessions'
import { requireAuth } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

/** The account's sign-in sessions, mounted at /auth/sessions. */
const router = createRouter('/auth/sessions', new Hono<{ Variables: AuthVariables }>())

export { router as authSessions }

/** Only a signed-in session may see or end the account's sessions, not an agent run. */
function requireSession(c: Context<{ Variables: AuthVariables }>): string {
  const sessionId = c.get('sessionId')

  if (!sessionId) throw new AppError(403, 'session_required', 'Sign in to manage your sessions')

  return sessionId
}

router.handle('auth.sessions.list', requireAuth, async (c) =>
  c.json({ sessions: await listUserSessions(c.get('userId'), requireSession(c)) }),
)

// Signs out every device but this one.
router.handle('auth.sessions.delete', requireAuth, async (c) =>
  c.json({ revoked: await revokeOtherUserSessions(c.get('userId'), requireSession(c)) }),
)

// `current` signs this client out.
router.handle('auth.sessions.byId.delete', requireAuth, async (c) => {
  const current = requireSession(c)
  const id = c.req.param('id') === 'current' ? current : c.req.param('id')

  if (!(await revokeUserSession(c.get('userId'), id))) {
    throw new AppError(404, 'not_found', 'No such session')
  }

  return c.body(null, 204)
})
