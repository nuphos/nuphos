import { Hono } from 'hono'
import { z } from 'zod'

import { sessionTrailer } from '@/lib/agent/github-pull-autobind'
import { visibleBindings } from '@/lib/byos/access'
import { handleBindingAccess } from '@/lib/byos/access-routes'
import { findGithubInstallation } from '@/lib/byos/account'
import {
  GithubApiError,
  getGithubAppSlug,
  getInstallation,
  getInstallationToken,
  invalidateInstallationToken,
  listInstallationRepositories,
} from '@/lib/byos/github'
import { githubInstallStartUrl, signInstallFlowState } from '@/lib/byos/github-install-flow'
import { bindingShareOf, bindingShareSchema } from '@/lib/byos/initial-access'
import { verifyPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { AppError } from '@/lib/errors'
import { getNuphosUserById } from '@/lib/identity'
import { parseObjectId } from '@/lib/objectid'
import { personalCredentialSubjectFor, personalGithubToken } from '@/lib/personal-credentials'
import { noteHeld } from '@/lib/personal-credentials/held'
import { zv } from '@/lib/validate'
import {
  disconnectBinding,
  requireCanDisconnect,
  requireGithubInstallation,
  requireGithubMemberAccess,
  requireTeamRole,
} from '@/middleware/auth'
import { teamByosBindings } from '@/models'
import { registerGithubRepoDataRoutes } from '@/routes/github-installations/repo-data'
import { handleGithubError, publicView } from '@/routes/github-installations/shared'
import { createRouter } from '@/routes/registry/router'

import type { TeamAuthVariables, GithubInstallationVariables } from '@/middleware/auth'

export { publicView } from '@/routes/github-installations/shared'

const router = createRouter(
  '/teams/:teamId/github-installations',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

const bindSchema = z.object({
  installationId: z.number().int().positive(),
})

router.handle('teams.githubInstallations.list', async (c) => {
  const teamId = parseObjectId(c.get('teamId'), 'teamId')
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { githubInstallations: 1 } },
  )

  return c.json({
    installations: visibleBindings(doc?.githubInstallations, c.get('userId')).map(publicView),
  })
})

// The trailer a session puts on its commits so its PR is linked to it when opened.
router.handle('teams.githubInstallations.sessionTrailer.list', (c) => {
  const bearer = c.req.header('Authorization')?.slice('Bearer '.length)
  const sessionId = bearer ? verifyPreviewMcpToken(bearer)?.sid : undefined
  const repository = c.req.query('repository') ?? ''
  const branch = c.req.query('branch') ?? ''

  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !branch) {
    throw new AppError(400, 'invalid_request', 'repository (owner/name) and branch are required')
  }

  return c.json({ trailer: sessionId ? sessionTrailer(sessionId, repository, branch) : null })
})

router.handle(
  'teams.githubInstallations.installUrl.list',
  requireTeamRole('ADMINISTRATOR'),
  (c) => {
    const slug = getGithubAppSlug()
    const state = c.req.query('state')
    const share = c.req.query('shareMode')
      ? bindingShareSchema.safeParse({
          mode: c.req.query('shareMode'),
          memberIds: c.req.query('shareMemberIds')?.split(',').filter(Boolean),
        })
      : null

    if (share && !share.success) throw new AppError(400, 'invalid_share', 'shareMode is not valid')
    const url = githubInstallStartUrl(
      signInstallFlowState({
        t: c.get('teamId'),
        u: c.get('userId'),
        ...(state ? { s: state } : {}),
        ...(share?.data ? { sh: bindingShareOf(share.data, c) } : {}),
      }),
    )

    if (!slug || !url) {
      throw new AppError(
        503,
        'github_app_not_configured',
        'GitHub App is not configured (set GITHUB_APP_SLUG and NUPHOS_PUBLIC_BACKEND_URL)',
      )
    }

    return c.json({ url, appSlug: slug })
  },
)

// The GitHub setup callback binds after verifying the installer; this only
// confirms the result to clients that finish the flow by calling it.
router.handle(
  'teams.githubInstallations.create',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', bindSchema),
  async (c) => {
    const { installationId } = c.req.valid('json')
    const binding = await findGithubInstallation(
      parseObjectId(c.get('teamId'), 'teamId'),
      installationId,
    )

    if (!binding) {
      throw new AppError(
        403,
        'github_installation_not_verified',
        'GitHub did not confirm that you can access this installation. Install or configure the GitHub App from Nuphos again.',
      )
    }

    return c.json(publicView(binding), 201)
  },
)

const installationRouter = createRouter(
  '/teams/:teamId/github-installations/:installationId',
  new Hono<{ Variables: GithubInstallationVariables }>(),
)

installationRouter.use(requireGithubInstallation())

installationRouter.handle(
  'teams.githubInstallations.delete',
  requireTeamRole('ADMINISTRATOR'),
  requireCanDisconnect('githubBinding'),
  async (c) => {
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const installationId = c.get('githubInstallationId')

    await disconnectBinding(c, teamId, 'githubInstallations', { installationId })
    invalidateInstallationToken(installationId)

    return c.body(null, 204)
  },
)

handleBindingAccess(
  installationRouter,
  { get: 'teams.githubInstallations.access.list', put: 'teams.githubInstallations.access.put' },
  'githubInstallations',
  (c) => c.get('githubBinding'),
)

// Registered after the admin routes above, so it guards only the routes below,
// which all act with an installation token.
installationRouter.use(requireGithubMemberAccess())

installationRouter.handle('teams.githubInstallations.get', async (c) => {
  const installationId = c.get('githubInstallationId')
  const accountLogin = c.get('githubAccountLogin')
  const accountType = c.get('githubAccountType')
  let live

  try {
    live = await getInstallation(installationId)
  } catch (e) {
    if (e instanceof GithubApiError && e.status === 404) {
      return c.json({
        installationId,
        accountLogin,
        accountType,
        suspended: true,
        permissions: {},
      })
    }
    handleGithubError(e, 'Failed to fetch installation')
  }

  return c.json({
    installationId,
    accountLogin,
    accountType,
    targetType: live.repositorySelection,
    suspended: live.suspendedAt !== null,
    permissions: live.permissions,
    events: live.events,
  })
})

installationRouter.handle('teams.githubInstallations.repositories.list', async (c) => {
  const installationId = c.get('githubInstallationId')

  try {
    const repos = await listInstallationRepositories(installationId)

    return c.json({ repositories: repos })
  } catch (e) {
    handleGithubError(e, 'Failed to list repositories')
  }
})

installationRouter.handle(
  'teams.githubInstallations.token.list',
  requireTeamRole('ADMINISTRATOR', 'EDITOR'),
  async (c) => {
    const installationId = c.get('githubInstallationId')

    try {
      // The turn acts as its member (the sender, or the session owner for
      // automated work) when they connected a Personal Credential, unless the
      // agent asks for the team identity.
      const subject = await personalCredentialSubjectFor(
        'github',
        c.req.header('Authorization'),
        c.req.query('identity'),
      )
      const personal = subject ? await personalGithubToken(subject.userId, installationId) : null

      if (subject && personal) await noteHeld(subject.sessionId, [personal.account])
      const { token, expiresAt } = personal ?? (await getInstallationToken(installationId))

      // Conversation auth sets userId to the current actor, not the runtime owner.
      const actor = await getNuphosUserById(c.get('userId'))

      if (expiresAt) c.header('X-Credentials-Expires-At', expiresAt.toISOString())

      return c.json({
        token,
        expiresAt: expiresAt?.toISOString() ?? null,
        commitCoAuthor: actor ? { name: actor.name, email: actor.email } : null,
        installationId,
        accountLogin: c.get('githubAccountLogin'),
        actor: personal ? { kind: 'personal', login: personal.login } : { kind: 'team' },
      })
    } catch (e) {
      handleGithubError(e, 'Failed to mint installation token')
    }
  },
)

registerGithubRepoDataRoutes(installationRouter)

router.include(installationRouter)

export const githubInstallationsRoutes = router.mount()
