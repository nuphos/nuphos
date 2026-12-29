import { Hono } from 'hono'

import { answerCustomMcpSignInAsks, answerOwnSignInAsks } from '@/lib/agent/credential-asks'
import { desktopCallbackResponse } from '@/lib/desktop-callback-page'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import {
  claimPersonalCredential,
  deletePersonalCredential,
  listPersonalCredentials,
  PERSONAL_CREDENTIAL_PROVIDERS,
  stagePersonalCredentialOAuth,
  startPersonalCredentialOAuth,
} from '@/lib/personal-credentials'
import {
  claimCustomMcpOAuth,
  customMcpServerOfState,
  customMcpClientMetadata,
  stageCustomMcpOAuth,
} from '@/lib/personal-credentials/custom-mcp-oauth'
import { OAuth21UpstreamError } from '@/lib/personal-credentials/oauth21-http'
import { requireAuth } from '@/middleware/auth'
import { CUSTOM_MCP_PROVIDER } from '@/models'

import type { AuthVariables } from '@/middleware/auth'
import type { PersonalCredentialProvider } from '@/models'

// A member's own GitHub / Linear / Google grants. Only a signed-in user session reaches
// these: conversation tokens are not accepted by requireAuth, so an agent can
// never start, list or remove a Personal Credential.
export const personalCredentialRoutes = new Hono<{ Variables: AuthVariables }>()

// The approver's app claims the staged grant with its signed-in session.
const DESKTOP_RETURN = 'nuphos://personal-credential'

function providerParam(value: string | undefined): PersonalCredentialProvider {
  if (!PERSONAL_CREDENTIAL_PROVIDERS.includes(value as PersonalCredentialProvider)) {
    throw new AppError(404, 'not_found', 'Unknown Personal Credential provider')
  }

  return value as PersonalCredentialProvider
}

personalCredentialRoutes.get('/', requireAuth, async (c) =>
  c.json({ credentials: await listPersonalCredentials(c.get('userId')) }),
)

// Gmail / Google Drive name the team whose OAuth client to connect through.
personalCredentialRoutes.post('/:provider/start', requireAuth, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { teamId?: unknown } | null
  const teamId = typeof body?.teamId === 'string' ? body.teamId : undefined

  return c.json(
    await startPersonalCredentialOAuth(
      c.get('userId'),
      providerParam(c.req.param('provider')),
      teamId,
    ),
  )
})

// The member's own app finishes a grant the callback staged, proving with the
// callback's one-time code that the approval reached it.
personalCredentialRoutes.post('/:provider/complete', requireAuth, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { state?: unknown; code?: unknown } | null

  if (typeof body?.state !== 'string' || typeof body.code !== 'string') {
    throw new AppError(400, 'invalid_request', 'Body must include the callback state and code')
  }

  const rawProvider = c.req.param('provider')

  if (rawProvider === CUSTOM_MCP_PROVIDER) {
    const claimed = await claimCustomMcpOAuth(c.get('userId'), body.state, body.code)

    void answerCustomMcpSignInAsks(c.get('userId'), claimed.teamId, claimed.serverId)

    return c.json(claimed)
  }

  const claimed = await claimPersonalCredential(
    c.get('userId'),
    providerParam(rawProvider),
    body.state,
    body.code,
  )

  // Awaited: a client that reloads its questions once signed in must see them gone.
  await answerOwnSignInAsks(c.get('userId'), claimed.provider)

  return c.json(claimed)
})

personalCredentialRoutes.delete('/:provider', requireAuth, async (c) => {
  await deletePersonalCredential(
    c.get('userId'),
    providerParam(c.req.param('provider')),
    c.req.query('teamId'),
    c.req.query('connectionId'),
  )

  return c.body(null, 204)
})

function callbackErrorCode(provider: string, error: unknown): string {
  if (error instanceof AppError) return error.code
  // A custom MCP server's token endpoint says which setting it refused.
  if (provider === CUSTOM_MCP_PROVIDER && error instanceof OAuth21UpstreamError) {
    return /^[a-z_]{1,64}$/u.exec(error.oauthError ?? '')?.[0] ?? 'exchange_failed'
  }

  return 'exchange_failed'
}

// Public: authorization servers fetch this to identify Nuphos by URL (CIMD).
personalCredentialRoutes.get(`/${CUSTOM_MCP_PROVIDER}/client-metadata.json`, (c) => {
  const metadata = customMcpClientMetadata()

  if (!metadata) throw new AppError(404, 'not_found', 'Browser sign-in is not available here.')

  c.header('Cache-Control', 'public, max-age=300')

  return c.json(metadata)
})

// Public: the provider redirects the browser here. The state ties the code to
// the member who started the flow; it is single-use and expires in 10 minutes.
personalCredentialRoutes.get('/:provider/callback', async (c) => {
  const rawProvider = c.req.param('provider')
  const provider =
    rawProvider === CUSTOM_MCP_PROVIDER ? CUSTOM_MCP_PROVIDER : providerParam(rawProvider)
  const state = c.req.query('state') ?? ''
  const code = c.req.query('code') ?? ''
  // Composio returns with status and connected_account_id instead of a code.
  const composio = c.req.query('status')
  const error = c.req.query('error') ?? (composio === 'failed' ? 'access_denied' : undefined)
  const back = (params: Record<string, string>) =>
    desktopCallbackResponse(c, DESKTOP_RETURN, params)
  // Two custom MCP sign-ins can be open at once, so a failure has to say whose it is.
  const serverId =
    provider === CUSTOM_MCP_PROVIDER && state
      ? await customMcpServerOfState(state).catch(() => undefined)
      : undefined
  const refused = (error: string) =>
    back({ provider, ...(state ? { state } : {}), ...(serverId ? { serverId } : {}), error })

  if (!state || error || (!code && composio !== 'success')) {
    return refused(error ?? 'missing_code')
  }
  try {
    const staged =
      provider === CUSTOM_MCP_PROVIDER
        ? await stageCustomMcpOAuth(state, code, c.req.query('iss'))
        : await stagePersonalCredentialOAuth(provider, state, code, c.req.query('iss'))

    return back({ provider, ...staged })
  } catch (error) {
    logError('personal_credential.callback_failed', error, { provider })

    return refused(callbackErrorCode(provider, error))
  }
})
