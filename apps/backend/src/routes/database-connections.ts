import { Hono } from 'hono'

import { AppError } from '@/lib/errors'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables } from '@/middleware/auth'

function retired(): never {
  throw new AppError(
    410,
    'database_connections_retired',
    'Database Connections have been retired. Use the database-cli skill with Vault or a direct connection string.',
  )
}

/**
 * Minimal compatibility shim for already-shipped Desktop clients while they
 * upgrade past the retired Database Connections feature.
 *
 * Older Desktop builds call `GET /teams/:teamId/database-connections` on launch
 * and team switch and show an error toast on non-2xx responses, so list calls
 * return an empty list. Every other endpoint responds 410 Gone.
 */
const router = createRouter(
  '/teams/:teamId/database-connections',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

router.handle('teams.databaseConnections.list', (c) => c.json({ connections: [] }))
router.handle('teams.databaseConnections.create', () => retired())
router.handle('teams.databaseConnections.put', () => retired())
router.handle('teams.databaseConnections.update', () => retired())
router.handle('teams.databaseConnections.delete', () => retired())
router.handle('teams.databaseConnections.any.list', () => retired())
router.handle('teams.databaseConnections.any.create', () => retired())
router.handle('teams.databaseConnections.any.put', () => retired())
router.handle('teams.databaseConnections.any.update', () => retired())
router.handle('teams.databaseConnections.any.delete', () => retired())

export const databaseConnectionsRoutes = router.mount()
