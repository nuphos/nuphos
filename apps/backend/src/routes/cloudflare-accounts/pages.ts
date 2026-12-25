import { z } from 'zod'

import {
  listPagesProjects,
  getPagesProject,
  deletePagesProject,
  listPagesDeployments,
  createPagesDeployment,
  retryPagesDeployment,
  rollbackPagesDeployment,
  getPagesDeploymentLogs,
  listPagesDomains,
  addPagesDomain,
  deletePagesDomain,
} from '@/lib/byos/cloudflare-pages'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import {
  accountHandleFor,
  parseCloudflareIdParam,
  parseNameParam,
} from '@/routes/cloudflare-accounts/shared'

import type { CloudflareAccountRouter } from '@/routes/cloudflare-accounts/shared'

const pagesDeploymentSchema = z
  .object({ branch: z.string().trim().min(1).max(256).optional() })
  .strict()

const pagesDomainSchema = z.object({ name: z.string().trim().min(1).max(256) }).strict()

export function registerCloudflarePagesRoutes(router: CloudflareAccountRouter): void {
  router.handle('teams.cloudflareAccounts.pages.projects.list', async (c) => {
    const projects = await listPagesProjects(await accountHandleFor(c))

    return c.json({ projects })
  })

  router.handle('teams.cloudflareAccounts.pages.projects.get', async (c) => {
    const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
    const project = await getPagesProject(await accountHandleFor(c), projectName)

    return c.json(project)
  })

  router.handle(
    'teams.cloudflareAccounts.pages.projects.delete',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const projectName = parseNameParam(c.req.param('projectName'), 'projectName')

      await deletePagesProject(await accountHandleFor(c), projectName)

      return c.body(null, 204)
    },
  )

  router.handle('teams.cloudflareAccounts.pages.projects.deployments.list', async (c) => {
    const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
    const deployments = await listPagesDeployments(await accountHandleFor(c), projectName)

    return c.json({ deployments })
  })

  router.handle(
    'teams.cloudflareAccounts.pages.projects.deployments.create',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', pagesDeploymentSchema),
    async (c) => {
      const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
      const deployment = await createPagesDeployment(
        await accountHandleFor(c),
        projectName,
        c.req.valid('json').branch,
      )

      return c.json(deployment, 201)
    },
  )

  router.handle(
    'teams.cloudflareAccounts.pages.projects.deployments.retry.create',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
      const deploymentId = parseCloudflareIdParam(c.req.param('deploymentId'), 'deploymentId')
      const deployment = await retryPagesDeployment(
        await accountHandleFor(c),
        projectName,
        deploymentId,
      )

      return c.json(deployment)
    },
  )

  router.handle(
    'teams.cloudflareAccounts.pages.projects.deployments.rollback.create',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
      const deploymentId = parseCloudflareIdParam(c.req.param('deploymentId'), 'deploymentId')
      const deployment = await rollbackPagesDeployment(
        await accountHandleFor(c),
        projectName,
        deploymentId,
      )

      return c.json(deployment)
    },
  )

  router.handle('teams.cloudflareAccounts.pages.projects.deployments.logs.list', async (c) => {
    const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
    const deploymentId = parseCloudflareIdParam(c.req.param('deploymentId'), 'deploymentId')
    const logs = await getPagesDeploymentLogs(await accountHandleFor(c), projectName, deploymentId)

    return c.json({ logs })
  })

  router.handle('teams.cloudflareAccounts.pages.projects.domains.list', async (c) => {
    const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
    const domains = await listPagesDomains(await accountHandleFor(c), projectName)

    return c.json({ domains })
  })

  router.handle(
    'teams.cloudflareAccounts.pages.projects.domains.create',
    requireTeamRole('ADMINISTRATOR'),
    zv('json', pagesDomainSchema),
    async (c) => {
      const projectName = parseNameParam(c.req.param('projectName'), 'projectName')

      await addPagesDomain(await accountHandleFor(c), projectName, c.req.valid('json').name)

      return c.body(null, 201)
    },
  )

  router.handle(
    'teams.cloudflareAccounts.pages.projects.domains.delete',
    requireTeamRole('ADMINISTRATOR'),
    async (c) => {
      const projectName = parseNameParam(c.req.param('projectName'), 'projectName')
      const domainName = parseNameParam(c.req.param('domainName'), 'domainName')

      await deletePagesDomain(await accountHandleFor(c), projectName, domainName)

      return c.body(null, 204)
    },
  )
}
