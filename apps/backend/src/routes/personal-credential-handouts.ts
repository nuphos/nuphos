import { Hono } from 'hono'
import { z } from 'zod'

import { config } from '@/config'
import { getConversationBySessionId } from '@/lib/agent/db'
import { verifyPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { AppError } from '@/lib/errors'
import { getNuphosUserById } from '@/lib/identity'
import { isTokenRevoked } from '@/lib/internal-token/revocation'
import {
  teamCredentialFor,
  personalGoogleTokenOf,
  personalOwnToken,
} from '@/lib/personal-credentials'
import { accountKeyOf } from '@/lib/personal-credentials/account-key'
import {
  composioToolProvider,
  composioUserId,
  executeComposioTool,
} from '@/lib/personal-credentials/composio'
import { NAMES } from '@/lib/personal-credentials/exchange'
import { isGoogleProvider, teamGoogleClient } from '@/lib/personal-credentials/google'
import { handOut } from '@/lib/personal-credentials/held'
import { isTeamScoped } from '@/lib/personal-credentials/team-scoped'
import { zv } from '@/lib/validate'
import { effectiveCredentialAccess } from '@/routes/agent/credential-access'
import { createRouter } from '@/routes/registry/router'

import type { PersonalCredentialProvider } from '@/models'
import type { Router } from '@/routes/registry/router'
import type { BlankEnv } from 'hono/types'

// The handouts of a member's own grants to an agent conversation. They check the
// conversation token themselves and import no auth middleware, so mounting them in
// the agent-session router does not load personal-credentials.ts with the real one.

/** The conversation token's claims, when its owner is asking and selected `provider`. */
async function ownerClaims(authorization: string, provider: PersonalCredentialProvider) {
  const what = `Your own ${NAMES[provider]} credential`
  const claims = authorization.startsWith('Bearer ')
    ? verifyPreviewMcpToken(authorization.slice('Bearer '.length))
    : null

  if (!claims || (await isTokenRevoked(claims))) {
    throw new AppError(403, 'forbidden', 'Only an agent conversation can use this handout')
  }
  // An exchanged token vends only the credentials it names; a member's own grants are not among them.
  if (claims.lim) {
    throw new AppError(403, 'forbidden', 'This token is limited to other credentials')
  }
  // Only a turn the owner started acts as the owner: one acting for anyone else,
  // such as a teammate's message or answer, gets none of the owner's grants.
  if (claims.sub !== claims.own) {
    throw new AppError(
      403,
      'personal_credential_owner_only',
      `${what} is only available in conversations you own`,
    )
  }
  const conversation = await getConversationBySessionId(claims.sid)
  const access = conversation && (await effectiveCredentialAccess(conversation))
  const ids = access?.personalCredentialIds

  // As for connectors, a conversation with no list keeps its reach.
  if (conversation?.userId !== claims.own || (ids && !ids.includes(provider))) {
    throw new AppError(
      403,
      'personal_credential_not_selected',
      `${what} is not selected for this conversation`,
    )
  }

  return claims
}

const notConnected = (name: string) =>
  new AppError(
    404,
    'personal_credential_not_connected',
    `This member has not connected ${name}, or must reconnect it. Ask for it with request_user_decision \`credentials\`: the card lets them connect it.`,
  )

const handedOut = (personal: { token: string; expiresAt: Date | null; login: string }) => ({
  token: personal.token,
  expiresAt: personal.expiresAt?.toISOString() ?? null,
  login: personal.login,
})

// Mounted under /teams/:teamId for conversation tokens: the agent's handout of a
// member's own grant. It is always the session owner's own, and a teammate's
// message in that session gets none: a shared session may run on someone else's
// runtime, so the grant never leaves its owner's sessions. Every one follows the
// conversation's selection (personalCredentialIds) as connectors do; Google grants are
// also issued by this team's OAuth client (or Composio), GitHub and Linear need
// no team binding.
function registerTokenRoute(
  router: Router<
    | '/teams/:teamId/personal-credentials'
    | '/agent-sessions/:sessionId/teams/:teamId/personal-credentials',
    BlankEnv
  >,
  id: 'teams.personalCredentials.token.list' | 'agentSessions.teams.personalCredentials.token.list',
): void {
  router.handle(id, async (c) => {
    const provider = c.req.param('provider')
    const authorization = c.req.header('Authorization') ?? ''

    if (provider === 'github' || provider === 'linear') {
      const claims = await ownerClaims(authorization, provider)
      const own = await personalOwnToken(claims.own, provider, c.req.query('connectionId'))

      if (!own) throw notConnected(NAMES[provider])
      const personal = await handOut(claims.sid, own)

      // In the shape each skill's setup script already reads for the team handout.
      if (provider === 'linear')
        return c.json({ ...handedOut(personal), accessToken: personal.token })
      const owner = await getNuphosUserById(claims.own)

      return c.json({
        ...handedOut(personal),
        accountLogin: personal.login,
        actor: { kind: 'personal', login: personal.login },
        commitCoAuthor: owner ? { name: owner.name, email: owner.email } : null,
      })
    }
    if (!isTeamScoped(provider)) {
      throw new AppError(404, 'not_found', 'Unknown Personal Credential provider')
    }
    const claims = await ownerClaims(authorization, provider)
    // The conversation token is only valid under its own /teams/:teamId.
    const teamId = claims.tid

    // Microsoft accounts have no Google OAuth client to check.
    if (
      isGoogleProvider(provider) &&
      !config.byos.composio.apiKey &&
      !(await teamGoogleClient(teamId))
    ) {
      throw new AppError(
        409,
        'google_oauth_client_not_configured',
        'This team has not added a Google OAuth client. An administrator can add one in Team settings.',
      )
    }
    const credential = await teamCredentialFor(
      claims.own,
      provider,
      teamId,
      c.req.query('connectionId'),
    )

    if (credential?.composioAccountId) {
      throw new AppError(
        409,
        'personal_credential_via_composio',
        'This member connected through Composio: run its tools with POST /teams/:teamId/composio/execute',
      )
    }
    const personal = credential && (await personalGoogleTokenOf(credential))

    if (!personal) throw notConnected(NAMES[provider])

    return c.json(handedOut(await handOut(claims.sid, personal)))
  })
}

const teamTokenRouter = createRouter('/teams/:teamId/personal-credentials', new Hono())

registerTokenRoute(teamTokenRouter, 'teams.personalCredentials.token.list')

export const personalCredentialTokenRoutes = teamTokenRouter.mount()

export const sessionPersonalCredentialTokenRouter = createRouter(
  '/agent-sessions/:sessionId/teams/:teamId/personal-credentials',
  new Hono(),
)

registerTokenRoute(
  sessionPersonalCredentialTokenRouter,
  'agentSessions.teams.personalCredentials.token.list',
)

// Mounted under /teams/:teamId for conversation tokens: runs one Gmail or
// Google Drive tool through the session owner's own Composio connection in
// this team. The Composio API key never leaves the backend.
const composioRouter = createRouter('/teams/:teamId/composio', new Hono())

const executeSchema = z
  .object({
    tool: z.string().max(100),
    arguments: z.record(z.string(), z.unknown()).default({}),
    // Which of the member's connected accounts to run as; optional only while there is one.
    connectionId: z.string().max(40).optional(),
  })
  .strict()

composioRouter.handle('teams.composio.execute.create', zv('json', executeSchema), async (c) => {
  const { tool, arguments: args, connectionId } = c.req.valid('json')
  const provider = composioToolProvider(tool)

  if (!provider) {
    throw new AppError(
      400,
      'tool_not_allowed',
      'Only Gmail, Google Drive, Google Calendar, Google Sheets, Google Docs, Google Slides, Outlook, OneDrive and Microsoft Teams tools on the supported list, other than permanent deletion, can run here',
    )
  }
  const claims = await ownerClaims(c.req.header('Authorization') ?? '', provider)
  const credential = await teamCredentialFor(claims.own, provider, claims.tid, connectionId, true)

  if (!credential?.composioAccountId) {
    throw notConnected(NAMES[provider])
  }
  const { connectedAccountId } = await handOut(claims.sid, {
    account: accountKeyOf(credential),
    connectedAccountId: credential.composioAccountId,
  })

  return c.json(
    await executeComposioTool({
      tool,
      connectedAccountId,
      composioUserId: composioUserId(claims.tid, claims.own),
      arguments: args,
    }),
  )
})

export const composioRoutes = composioRouter.mount()
