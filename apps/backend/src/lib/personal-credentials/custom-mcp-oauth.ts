import { createHash, randomBytes } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { decryptCustomMcpSecret } from '@/lib/byos/secrets'
import { publicBackendUrl } from '@/lib/claude-code-preview/runtime-backend-url'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import { mcpServerAuthType, teamMcpServers } from '@/lib/mcp/team-servers'
import { pinnedFetch } from '@/lib/net/safe-outbound'
import { parseObjectId } from '@/lib/objectid'
import { CUSTOM_MCP_PROVIDER, personalCredentialPendingOAuth, personalCredentials } from '@/models'

import { signInFields } from './account-key'
import {
  buildOAuth21AuthorizeUrl,
  clearCachedOAuth21Client,
  discoverOAuth21Metadata,
  exchangeOAuth21Code,
  generatePkce,
  OAuth21UpstreamError,
  pickTokenAuthMethod,
} from './oauth21'
import { registerCustomMcpClient } from './oauth21-client-resolve'
import { revokeQuietly } from './revoke'
import { open, seal } from './seal'

import type { OAuth21Fetch } from './oauth21'
import type { PersonalOAuth21Metadata } from '@/models'

export {
  customMcpOAuthStatuses,
  customMcpServerOfState,
  disconnectCustomMcpOAuth,
  personalCustomMcpToken,
  revokeAllGrantsForCustomMcpServer,
  type CustomMcpOAuthStatus,
  type CustomMcpOAuthTokenResult,
} from './custom-mcp-oauth-store'

const PENDING_TTL_MS = 10 * 60 * 1000

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

const trimSlash = (value: string): string => {
  let end = value.length

  while (end > 0 && value[end - 1] === '/') end -= 1

  return value.slice(0, end)
}

export function customMcpOAuthCallbackUrl(): string | null {
  const base = publicBackendUrl()

  return base?.startsWith('https://')
    ? `${base.replace(/\/$/u, '')}/personal-credentials/${CUSTOM_MCP_PROVIDER}/callback`
    : null
}

async function loadOAuthServer(teamId: string, serverId: string) {
  const server = await teamMcpServers().findOne({
    _id: parseObjectId(serverId, 'mcpServerId'),
    teamId,
  })

  if (!server) throw new AppError(404, 'mcp_server_not_found', 'MCP server not found.')
  if (mcpServerAuthType(server) !== 'oauth') {
    throw new AppError(400, 'mcp_server_not_oauth', 'This MCP server does not use browser sign-in.')
  }

  return server
}

/** Starts a personal OAuth 2.1 + PKCE browser sign-in flow for a team OAuth MCP server. */
export async function startCustomMcpOAuth(
  userId: string,
  teamId: string,
  serverId: string,
  fetchFn: OAuth21Fetch = pinnedFetch,
): Promise<{ authorizeUrl: string; state: string }> {
  const redirectUri = customMcpOAuthCallbackUrl()

  if (!redirectUri) {
    throw new AppError(
      503,
      'oauth_callback_unavailable',
      'Browser sign-in requires an HTTPS NUPHOS_PUBLIC_BACKEND_URL.',
    )
  }
  const server = await loadOAuthServer(teamId, serverId)
  const meta = await discoverOAuth21Metadata(server.url, fetchFn)
  const clientId =
    server.oauth?.clientId ??
    (await registerCustomMcpClient(meta.registrationEndpoint, redirectUri, fetchFn))
  const tokenEndpointAuthMethod = pickTokenAuthMethod(
    Boolean(server.oauth?.encryptedClientSecret),
    meta.tokenEndpointAuthMethods,
  )
  const scopes = server.oauth?.scopes?.length ? server.oauth.scopes : undefined
  const pkce = generatePkce()
  const state = randomBytes(24).toString('base64url')
  const oauthPending: PersonalOAuth21Metadata & { redirectUri: string } = {
    issuer: meta.issuer,
    clientId,
    tokenEndpoint: meta.tokenEndpoint,
    ...(meta.revocationEndpoint ? { revocationEndpoint: meta.revocationEndpoint } : {}),
    ...(meta.registrationEndpoint ? { registrationEndpoint: meta.registrationEndpoint } : {}),
    tokenEndpointAuthMethod,
    ...(meta.resource ? { resource: meta.resource } : {}),
    ...(scopes ? { scopes } : {}),
    redirectUri,
  }

  await personalCredentialPendingOAuth().insertOne({
    _id: state,
    userId,
    provider: CUSTOM_MCP_PROVIDER,
    teamId,
    customMcpServerId: server._id.toHexString(),
    customMcpServerUrl: server.url,
    oauthPending,
    encryptedCodeVerifier: seal(CUSTOM_MCP_PROVIDER, pkce.verifier),
    expiresAt: new Date(Date.now() + PENDING_TTL_MS),
  })

  return {
    state,
    authorizeUrl: buildOAuth21AuthorizeUrl({
      authorizationEndpoint: meta.authorizationEndpoint,
      clientId,
      redirectUri,
      state,
      codeChallenge: pkce.challenge,
      scopes,
      resource: meta.resource,
    }),
  }
}

/** The server a pending sign-in is for, so that a refused callback can name it. Read it before
 *  staging, which consumes the pending sign-in even when it then fails. */
export async function customMcpServerOfState(state: string): Promise<string | undefined> {
  const pending = await personalCredentialPendingOAuth().findOne({
    _id: state,
    provider: CUSTOM_MCP_PROVIDER,
  })

  return pending?.customMcpServerId
}

/** Browser callback: exchanges the code and stages the personal grant for deep-link claim. */
export async function stageCustomMcpOAuth(
  state: string,
  code: string,
  callbackIssuer?: string,
  fetchFn: OAuth21Fetch = pinnedFetch,
): Promise<{ state: string; code: string; serverId: string }> {
  const pending = await personalCredentialPendingOAuth().findOneAndDelete({
    _id: state,
    provider: CUSTOM_MCP_PROVIDER,
    staged: { $exists: false },
    expiresAt: { $gt: new Date() },
  })

  if (
    !pending?.teamId ||
    !pending.customMcpServerId ||
    !pending.oauthPending ||
    !pending.encryptedCodeVerifier
  ) {
    throw new AppError(400, 'invalid_state', 'This sign-in request expired or was already used.')
  }
  if (
    callbackIssuer &&
    pending.oauthPending.issuer &&
    trimSlash(callbackIssuer) !== trimSlash(pending.oauthPending.issuer)
  ) {
    throw new AppError(400, 'oauth_issuer_mismatch', 'Authorization callback issuer did not match.')
  }
  const membership = await getTeamMembership(pending.userId, pending.teamId)

  if (!membership) {
    throw new AppError(403, 'forbidden', 'You are no longer a member of this team.')
  }
  const server = await loadOAuthServer(pending.teamId, pending.customMcpServerId)

  if (pending.customMcpServerUrl && server.url !== pending.customMcpServerUrl) {
    throw new AppError(409, 'mcp_server_url_changed', 'The MCP server URL changed. Sign in again.')
  }
  const { redirectUri, ...oauthMeta } = pending.oauthPending
  const clientSecret = server.oauth?.encryptedClientSecret
    ? decryptCustomMcpSecret(server.oauth.encryptedClientSecret)
    : undefined
  let tokens

  try {
    tokens = await exchangeOAuth21Code(
      {
        tokenEndpoint: oauthMeta.tokenEndpoint,
        clientId: server.oauth?.clientId ?? oauthMeta.clientId,
        clientSecret,
        authMethod: oauthMeta.tokenEndpointAuthMethod,
        redirectUri,
        code,
        codeVerifier: open(CUSTOM_MCP_PROVIDER, pending.encryptedCodeVerifier),
        resource: oauthMeta.resource,
      },
      fetchFn,
    )
  } catch (error) {
    if (error instanceof OAuth21UpstreamError && error.oauthError === 'invalid_client') {
      clearCachedOAuth21Client(oauthMeta.registrationEndpoint, redirectUri)
    }
    throw error
  }
  const claimCode = randomBytes(24).toString('base64url')

  await personalCredentialPendingOAuth().insertOne({
    _id: state,
    userId: pending.userId,
    provider: CUSTOM_MCP_PROVIDER,
    teamId: pending.teamId,
    customMcpServerId: pending.customMcpServerId,
    customMcpServerUrl: server.url,
    codeHash: sha256(claimCode),
    staged: {
      providerUserId: `${pending.teamId}:${pending.customMcpServerId}`,
      login: server.name,
      teamId: pending.teamId,
      customMcpServerId: pending.customMcpServerId,
      customMcpServerUrl: server.url,
      oauth: oauthMeta,
      encryptedAccessToken: seal(CUSTOM_MCP_PROVIDER, tokens.accessToken),
      encryptedRefreshToken: tokens.refreshToken
        ? seal(CUSTOM_MCP_PROVIDER, tokens.refreshToken)
        : null,
      accessTokenExpiresAt: tokens.expiresAt,
    },
    expiresAt: new Date(Date.now() + PENDING_TTL_MS),
  })

  return { state, code: claimCode, serverId: pending.customMcpServerId }
}

/** Claims a staged personal OAuth grant for the signed-in member who initiated it. */
export async function claimCustomMcpOAuth(
  userId: string,
  state: string,
  code: string,
): Promise<{
  id: string
  provider: typeof CUSTOM_MCP_PROVIDER
  serverId: string
  teamId: string
  status: 'connected'
  connectedAt: string
}> {
  const ready = await personalCredentialPendingOAuth().findOneAndDelete({
    _id: state,
    provider: CUSTOM_MCP_PROVIDER,
    userId,
    codeHash: sha256(code),
    expiresAt: { $gt: new Date() },
  })

  if (!ready?.staged?.customMcpServerId || !ready.staged.teamId) {
    throw new AppError(404, 'oauth_not_ready', 'No approved sign-in is waiting for this request.')
  }
  const server = await loadOAuthServer(ready.staged.teamId, ready.staged.customMcpServerId)

  if (ready.staged.customMcpServerUrl && server.url !== ready.staged.customMcpServerUrl) {
    throw new AppError(409, 'mcp_server_url_changed', 'The MCP server URL changed. Sign in again.')
  }
  const now = new Date()
  const newId = new ObjectId()
  const previous = await personalCredentials().findOneAndUpdate(
    {
      userId,
      provider: CUSTOM_MCP_PROVIDER,
      teamId: ready.staged.teamId,
      customMcpServerId: ready.staged.customMcpServerId,
    },
    {
      $set: {
        ...ready.staged,
        ...signInFields(ready.staged, CUSTOM_MCP_PROVIDER),
        customMcpServerUrl: server.url,
        updatedAt: now,
      },
      $unset: { reconnectRequiredAt: '' },
      $setOnInsert: { _id: newId, createdAt: now },
    },
    { upsert: true, returnDocument: 'before' },
  )

  if (previous) void revokeQuietly(previous)

  return {
    id: (previous?._id ?? newId).toHexString(),
    provider: CUSTOM_MCP_PROVIDER,
    serverId: ready.staged.customMcpServerId,
    teamId: ready.staged.teamId,
    status: 'connected',
    connectedAt: (previous?.createdAt ?? now).toISOString(),
  }
}
