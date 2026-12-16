import { Hono } from 'hono'

import { AppError } from '@/lib/errors'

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
export const databaseConnectionsRoutes = new Hono<{ Variables: TeamAuthVariables }>()

databaseConnectionsRoutes.get('/', (c) => c.json({ connections: [] }))
databaseConnectionsRoutes.on(['POST', 'PUT', 'PATCH', 'DELETE'], '/', retired)
databaseConnectionsRoutes.on(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], '/*', retired)
