import { matchedRoutes } from 'hono/route'
import { ObjectId } from 'mongodb'

import { routes } from '@/generated/route-registry'
import { AppError } from '@/lib/errors'
import { isMfaEnabled } from '@/lib/identity/mfa'
import { userSessions } from '@/lib/identity/sessions'

import type { RouteArea } from '@/routes/registry/types'
import type { Context } from 'hono'

/**
 * Step-up re-authentication. A session counts as recently verified for
 * WINDOW_MS after it was signed in to, or after its last `markVerified` (a
 * code entered on POST /auth/mfa/reauth). With MFA on, sign-in itself needed
 * the second factor, so either moment is a second-factor check.
 *
 * MFA is optional, so accounts without it are only asked for a recent sign-in
 * where `forEveryAccount` says so (turning MFA on); elsewhere they pass.
 */
const WINDOW_MS = 10 * 60 * 1000

/**
 * The sensitive actions: each needs a recent check, not only a signed-in session.
 * Named by route, so a renamed or removed route does not compile here.
 */
const STEP_UP_ROUTES = [
  // Connecting or changing a credential, including starting its OAuth flow.
  'teams.aliyunAccounts.create',
  'teams.asanaAccounts.startOauth.create',
  'teams.awsAccounts.create',
  'teams.azureAccounts.create',
  'teams.betterstackIntegrations.create',
  'teams.betterstackIntegrations.update',
  'teams.canvaIntegrations.startOauth.create',
  'teams.cloudflareAccounts.create',
  'teams.cloudflareAccounts.r2.s3Credentials.put',
  'teams.cloudflareAccounts.startOauth.create',
  'teams.connectorOauth.complete.create',
  'teams.discordInstallations.startOauth.create',
  'teams.figmaIntegrations.startOauth.create',
  'teams.gcpProjects.create',
  'teams.githubInstallations.create',
  'teams.gitlabBindings.startOauth.create',
  'teams.googleOauthClient.put',
  'teams.grafanaInstances.create',
  'teams.hetznerAccounts.create',
  'teams.huaweiAccounts.create',
  'teams.instaboxAccounts.create',
  'teams.instaboxAccounts.key.put',
  'teams.jiraSites.startOauth.create',
  'teams.larkInstallations.put',
  'teams.linearWorkspaces.startOauth.create',
  'teams.linodeAccounts.create',
  'teams.mcpServers.create',
  'teams.mcpServers.oauth.start.create',
  'teams.mcpServers.update',
  'teams.monidIntegrations.create',
  'teams.notionIntegrations.create',
  'teams.onpremClusters.create',
  'teams.onpremClusters.kubeconfig.put',
  'teams.onpremClusters.rotateToken.create',
  'teams.plaudAccounts.startOauth.create',
  'teams.posthogIntegrations.startOauth.create',
  'teams.resendIntegrations.create',
  'teams.secureframeIntegrations.create',
  'teams.sentryAccounts.startOauth.create',
  'teams.slackInstallations.startOauth.create',
  'teams.sonarqubeIntegrations.create',
  'teams.supabaseIntegrations.startOauth.create',
  'teams.tailscaleClients.create',
  'teams.tailscaleClients.sandboxAccess.put',
  'teams.telegram.put',
  'teams.tencentAccounts.create',
  'teams.trelloIntegrations.startOauth.create',
  'teams.upstashAccounts.create',
  'teams.uptimeKumaInstances.create',
  'teams.uptimeKumaInstances.update',
  'teams.vantaIntegrations.create',
  'teams.vercelIntegrations.startOauth.create',
  'teams.volcengineAccounts.create',
  'teams.zeaburProviders.create',
  'personalCredentials.complete.create',
  'personalCredentials.start.create',
  'whatsapp.put',
  // Minting a credential for a terminal, a device or an agent.
  'agent.devices.joinTokens.create',
  'auth.cliTokens.create',
  'auth.device.approve.create',
  // Naming a program a computer runs as its owner.
  'agent.devices.agents.custom.put',
  // Letting someone else, or another device, in.
  'teams.allowedEmailDomains.put',
  'teams.invitations.create',
  'teams.vault.teamKey.recipients.approve.create',
  'teams.vault.teamKey.recovery.put',
  'vault.devices.approve.create',
  // The team and the account themselves.
  'auth.accountDeletion.create',
  'teams.delete',
  'teams.members.update',
  'teams.transferOwnership.create',
] as const satisfies readonly (keyof typeof routes)[]

const asking: ReadonlySet<string> = new Set(STEP_UP_ROUTES)

/** Whether each route asks, by every method and path it is served at. */
const byEndpoint = new Map<string, boolean>(
  Object.entries(routes as RouteArea).flatMap(([id, { method, path, aliases = [] }]) =>
    [path, ...aliases].map((served): [string, boolean] => [
      `${method.toUpperCase()} ${served}`,
      asking.has(id),
    ]),
  ),
)

/** Whether the route this request reaches asks for a recent check. */
export function isStepUpRequest(c: Context): boolean {
  // In serving order, so the first known route is the one that answers. The
  // middleware before it is matched too and has no entry.
  for (const { path } of matchedRoutes(c)) {
    const asks = byEndpoint.get(`${c.req.method} ${path}`) ?? byEndpoint.get(`ALL ${path}`)

    if (asks !== undefined) return asks
  }

  return false
}

export async function requireRecentVerification(
  userId: string,
  sessionId: string | undefined,
  forEveryAccount = false,
): Promise<void> {
  const mfa = await isMfaEnabled(userId)

  if (!mfa && !forEveryAccount) return
  // Only a sign-in session has a verification time to check.
  if (!sessionId) throw new AppError(403, 'session_required', 'Sign in again to continue')
  const session = await userSessions().findOne(
    { _id: new ObjectId(sessionId) },
    { projection: { createdAt: 1, verifiedAt: 1 } },
  )
  const verifiedAt = session?.verifiedAt ?? session?.createdAt

  if (verifiedAt && Date.now() - verifiedAt.getTime() < WINDOW_MS) return
  // `method` tells the app what to ask for: a code, or signing in again.
  throw new AppError(
    403,
    'reauth_required',
    mfa ? 'Enter a code from your authenticator app to continue.' : 'Sign in again to continue.',
    { method: mfa ? 'mfa' : 'sign_in' },
  )
}

/** The same rule for a page that asks for the code itself instead of answering an error. */
export async function isRecentlyVerified(userId: string, sessionId: string | undefined) {
  try {
    await requireRecentVerification(userId, sessionId)

    return true
  } catch (error) {
    if (error instanceof AppError && error.code === 'reauth_required') return false
    throw error
  }
}

export async function markVerified(sessionId: string): Promise<void> {
  await userSessions().updateOne(
    { _id: new ObjectId(sessionId) },
    { $set: { verifiedAt: new Date() } },
  )
}
