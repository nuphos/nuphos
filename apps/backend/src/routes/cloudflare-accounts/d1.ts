import { z } from 'zod'

import {
  listD1Databases,
  getD1Database,
  createD1Database,
  deleteD1Database,
  queryD1,
  listD1Tables,
} from '@/lib/byos/cloudflare-d1'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { accountHandleFor, parseD1IdParam } from '@/routes/cloudflare-accounts/shared'

import type { CloudflareAccountRouter } from '@/routes/cloudflare-accounts/shared'

const d1CreateSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    primaryLocationHint: z.string().trim().max(16).optional(),
  })
  .strict()

const d1QuerySchema = z
  .object({
    sql: z.string().min(1).max(100_000),
    params: z.array(z.string()).max(100).optional(),
  })
  .strict()

export function registerCloudflareD1Routes(router: CloudflareAccountRouter): void {
  router.handle('teams.cloudflareAccounts.d1.databases.list', async (c) => {
    const databases = await listD1Databases(await accountHandleFor(c))

    return c.json({ databases })
  })

  router.handle(
    'teams.cloudflareAccounts.d1.databases.create',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', d1CreateSchema),
    async (c) => {
      const database = await createD1Database(await accountHandleFor(c), c.req.valid('json'))

      return c.json(database, 201)
    },
  )

  router.handle('teams.cloudflareAccounts.d1.databases.get', async (c) => {
    const databaseId = parseD1IdParam(c.req.param('databaseId'))
    const database = await getD1Database(await accountHandleFor(c), databaseId)

    return c.json(database)
  })

  router.handle(
    'teams.cloudflareAccounts.d1.databases.delete',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const databaseId = parseD1IdParam(c.req.param('databaseId'))

      await deleteD1Database(await accountHandleFor(c), databaseId)

      return c.body(null, 204)
    },
  )

  router.handle('teams.cloudflareAccounts.d1.databases.tables.list', async (c) => {
    const databaseId = parseD1IdParam(c.req.param('databaseId'))
    const tables = await listD1Tables(await accountHandleFor(c), databaseId)

    return c.json({ tables })
  })

  router.handle(
    'teams.cloudflareAccounts.d1.databases.query.create',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', d1QuerySchema),
    async (c) => {
      const databaseId = parseD1IdParam(c.req.param('databaseId'))
      const { sql, params } = c.req.valid('json')
      const result = await queryD1(await accountHandleFor(c), databaseId, sql, params)

      return c.json(result)
    },
  )
}
