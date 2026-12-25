import { z } from 'zod'

import {
  listKvNamespaces,
  createKvNamespace,
  renameKvNamespace,
  deleteKvNamespace,
  listKvKeys,
  readKvValue,
  writeKvValue,
  deleteKvValue,
} from '@/lib/byos/cloudflare-kv'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import {
  accountHandleFor,
  parseCloudflareIdParam,
  requireQueryKey,
} from '@/routes/cloudflare-accounts/shared'

import type { CloudflareAccountRouter } from '@/routes/cloudflare-accounts/shared'

const kvNamespaceSchema = z.object({ title: z.string().trim().min(1).max(512) }).strict()

const kvWriteSchema = z
  .object({
    key: z.string().min(1).max(512),
    value: z.string().max(25 * 1024 * 1024),
    expirationTtl: z.number().int().min(60).max(2147483647).optional(),
  })
  .strict()

export function registerCloudflareKvRoutes(router: CloudflareAccountRouter): void {
  router.handle('teams.cloudflareAccounts.kv.namespaces.list', async (c) => {
    const namespaces = await listKvNamespaces(await accountHandleFor(c))

    return c.json({ namespaces })
  })

  router.handle(
    'teams.cloudflareAccounts.kv.namespaces.create',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', kvNamespaceSchema),
    async (c) => {
      const namespace = await createKvNamespace(
        await accountHandleFor(c),
        c.req.valid('json').title,
      )

      return c.json(namespace, 201)
    },
  )

  router.handle(
    'teams.cloudflareAccounts.kv.namespaces.put',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', kvNamespaceSchema),
    async (c) => {
      const namespaceId = parseCloudflareIdParam(c.req.param('namespaceId'), 'namespaceId')

      await renameKvNamespace(await accountHandleFor(c), namespaceId, c.req.valid('json').title)

      return c.body(null, 204)
    },
  )

  router.handle(
    'teams.cloudflareAccounts.kv.namespaces.delete',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const namespaceId = parseCloudflareIdParam(c.req.param('namespaceId'), 'namespaceId')

      await deleteKvNamespace(await accountHandleFor(c), namespaceId)

      return c.body(null, 204)
    },
  )

  router.handle('teams.cloudflareAccounts.kv.namespaces.keys.list', async (c) => {
    const namespaceId = parseCloudflareIdParam(c.req.param('namespaceId'), 'namespaceId')
    const page = await listKvKeys(await accountHandleFor(c), namespaceId, {
      prefix: c.req.query('prefix'),
      cursor: c.req.query('cursor') ?? null,
    })

    return c.json(page)
  })

  router.handle('teams.cloudflareAccounts.kv.namespaces.values.list', async (c) => {
    const namespaceId = parseCloudflareIdParam(c.req.param('namespaceId'), 'namespaceId')
    const key = requireQueryKey(c)
    const value = await readKvValue(await accountHandleFor(c), namespaceId, key)

    return c.json(value)
  })

  router.handle(
    'teams.cloudflareAccounts.kv.namespaces.values.put',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', kvWriteSchema),
    async (c) => {
      const namespaceId = parseCloudflareIdParam(c.req.param('namespaceId'), 'namespaceId')
      const { key, value, expirationTtl } = c.req.valid('json')

      await writeKvValue(await accountHandleFor(c), namespaceId, key, value, { expirationTtl })

      return c.body(null, 204)
    },
  )

  router.handle(
    'teams.cloudflareAccounts.kv.namespaces.values.delete',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const namespaceId = parseCloudflareIdParam(c.req.param('namespaceId'), 'namespaceId')
      const key = requireQueryKey(c)

      await deleteKvValue(await accountHandleFor(c), namespaceId, key)

      return c.body(null, 204)
    },
  )
}
