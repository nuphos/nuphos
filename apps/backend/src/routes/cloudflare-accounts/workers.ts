import { z } from 'zod'

import {
  listWorkerScripts,
  listWorkerDomains,
  getWorkerSettings,
  listWorkerCronTriggers,
  updateWorkerCronTriggers,
  listWorkerDeployments,
  getWorkerSubdomainEnabled,
  deleteWorkerScript,
} from '@/lib/byos/cloudflare-workers'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { accountHandleFor, parseNameParam } from '@/routes/cloudflare-accounts/shared'

import type { CloudflareAccountRouter } from '@/routes/cloudflare-accounts/shared'

const workerCronSchema = z
  .object({ crons: z.array(z.string().trim().min(1).max(256)).max(100) })
  .strict()

export function registerCloudflareWorkerRoutes(router: CloudflareAccountRouter): void {
  router.handle('teams.cloudflareAccounts.workers.scripts.list', async (c) => {
    const scripts = await listWorkerScripts(await accountHandleFor(c))

    return c.json({ scripts })
  })

  router.handle('teams.cloudflareAccounts.workers.domains.list', async (c) => {
    const domains = await listWorkerDomains(await accountHandleFor(c))

    return c.json({ domains })
  })

  router.handle('teams.cloudflareAccounts.workers.scripts.settings.list', async (c) => {
    const scriptName = parseNameParam(c.req.param('scriptName'), 'scriptName')
    const settings = await getWorkerSettings(await accountHandleFor(c), scriptName)

    return c.json(settings)
  })

  router.handle('teams.cloudflareAccounts.workers.scripts.schedules.list', async (c) => {
    const scriptName = parseNameParam(c.req.param('scriptName'), 'scriptName')
    const schedules = await listWorkerCronTriggers(await accountHandleFor(c), scriptName)

    return c.json({ schedules })
  })

  router.handle(
    'teams.cloudflareAccounts.workers.scripts.schedules.put',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', workerCronSchema),
    async (c) => {
      const scriptName = parseNameParam(c.req.param('scriptName'), 'scriptName')
      const schedules = await updateWorkerCronTriggers(
        await accountHandleFor(c),
        scriptName,
        c.req.valid('json').crons,
      )

      return c.json({ schedules })
    },
  )

  router.handle('teams.cloudflareAccounts.workers.scripts.deployments.list', async (c) => {
    const scriptName = parseNameParam(c.req.param('scriptName'), 'scriptName')
    const deployments = await listWorkerDeployments(await accountHandleFor(c), scriptName)

    return c.json({ deployments })
  })

  router.handle('teams.cloudflareAccounts.workers.scripts.subdomain.list', async (c) => {
    const scriptName = parseNameParam(c.req.param('scriptName'), 'scriptName')
    const enabled = await getWorkerSubdomainEnabled(await accountHandleFor(c), scriptName)

    return c.json({ enabled })
  })

  router.handle(
    'teams.cloudflareAccounts.workers.scripts.delete',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const scriptName = parseNameParam(c.req.param('scriptName'), 'scriptName')

      await deleteWorkerScript(await accountHandleFor(c), scriptName)

      return c.body(null, 204)
    },
  )
}
