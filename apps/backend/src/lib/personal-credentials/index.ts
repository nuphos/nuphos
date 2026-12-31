// A member's own GitHub / Linear / Google grant: connect, list, disconnect (handout: ./handout).
import { createHash, randomBytes } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { getDefaultClientCredentials } from '@/lib/byos/linear'
import { buildAuthorizeUrl } from '@/lib/byos/linear-oauth'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import {
  CUSTOM_MCP_PROVIDER,
  PERSONAL_CREDENTIAL_PROVIDERS,
  personalCredentialPendingOAuth,
  personalCredentials,
} from '@/models'

import { PLACEHOLDER_LOGINS, signInFields } from './account-key'
import { stagedComposioConnection, startComposioConnection } from './composio'
import { callbackUrl, exchangeGrant, notConfigured } from './exchange'
import { googleTeamFor, isGoogleProvider } from './google'
import { isMicrosoftProvider, microsoftTeamFor } from './microsoft'
import { pkceFlow } from './pkce'
import { exchangeRobinhoodGrant, startRobinhoodOAuth } from './robinhood'
import { isTeamScoped } from './team-scoped'
import { revokeQuietly } from './revoke'
import { seal } from './seal'

import type {
  PersonalCredential,
  PersonalCredentialPendingOAuth,
  PersonalCredentialProvider,
} from '@/models'
import type { Filter } from 'mongodb'

const PENDING_TTL_MS = 10 * 60 * 1000
const LINEAR_SCOPE = 'read,write'

export { PERSONAL_CREDENTIAL_PROVIDERS }

export type PersonalCredentialSummary = {
  /** The connection's own id: what a tool call names when a member has several accounts. */
  id: string
  provider: PersonalCredentialProvider
  login: string
  workspaceName: string | null
  /** Gmail / Google Drive: the team whose OAuth client issued the grant. */
  teamId: string | null
  connectedAt: string
  status: 'connected' | 'reconnect_required'
}

export async function listPersonalCredentials(
  userId: string,
): Promise<PersonalCredentialSummary[]> {
  const docs = await personalCredentials()
    .find(
      { userId },
      {
        projection: {
          provider: 1,
          login: 1,
          workspaceName: 1,
          teamId: 1,
          createdAt: 1,
          reconnectRequiredAt: 1,
        },
      },
    )
    .toArray()

  return docs
    .filter((doc) => doc.provider !== CUSTOM_MCP_PROVIDER)
    .map((doc) => ({
      id: doc._id.toHexString(),
      provider: doc.provider as PersonalCredentialProvider,
      login: doc.login,
      workspaceName: doc.workspaceName ?? null,
      teamId: doc.teamId ?? null,
      connectedAt: doc.createdAt.toISOString(),
      status: doc.reconnectRequiredAt ? 'reconnect_required' : 'connected',
    }))
}

export async function startPersonalCredentialOAuth(
  userId: string,
  provider: PersonalCredentialProvider,
  requestedTeamId?: string,
): Promise<{ authorizeUrl: string; state: string }> {
  if (provider === 'robinhood') return startRobinhoodOAuth(userId)
  const redirectUri = callbackUrl(provider)
  const state = randomBytes(24).toString('base64url')
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS)

  // Microsoft accounts only connect through Composio, which microsoftTeamFor has checked.
  if (isMicrosoftProvider(provider)) {
    const microsoftTeamId = await microsoftTeamFor(userId, requestedTeamId)

    if (!redirectUri) throw notConfigured(provider)

    return startComposioConnection({
      provider,
      userId,
      teamId: microsoftTeamId,
      state,
      redirectUri,
      expiresAt,
    })
  }
  const teamId = isGoogleProvider(provider)
    ? await googleTeamFor(userId, requestedTeamId)
    : undefined
  const flow = await pkceFlow(provider, teamId)

  // A team without its own Google client connects through Composio, which
  // googleTeamFor has checked is configured.
  if (isGoogleProvider(provider) && teamId && flow && !flow.client) {
    if (!redirectUri) throw notConfigured(provider)

    return startComposioConnection({ provider, userId, teamId, state, redirectUri, expiresAt })
  }
  if (flow) {
    if (!flow.client || !redirectUri || !flow.key) throw notConfigured(provider)
    const verifier = randomBytes(32).toString('base64url')
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url')

    await personalCredentialPendingOAuth().insertOne({
      _id: state,
      userId,
      provider,
      ...(teamId ? { teamId } : {}),
      encryptedCodeVerifier: seal(provider, verifier),
      expiresAt,
    })

    return {
      state,
      authorizeUrl: flow.authorizeUrl({
        clientId: flow.client.clientId,
        redirectUri,
        state,
        codeChallenge,
      }),
    }
  }
  const client = getDefaultClientCredentials()

  if (!client || !redirectUri || !config.byos.linear.encryptionKey) throw notConfigured(provider)
  await personalCredentialPendingOAuth().insertOne({ _id: state, userId, provider, expiresAt })

  return {
    state,
    authorizeUrl: buildAuthorizeUrl({
      clientId: client.clientId,
      redirectUri,
      state,
      scope: LINEAR_SCOPE,
      actor: 'user',
    }),
  }
}

/**
 * The browser callback: exchanges the code and stages the grant. Saving it
 * straight away would trust whoever approved at the provider, so it waits for
 * claimPersonalCredential: only the approver's own app gets the one-time code,
 * and claiming also needs the session of the member who started the flow.
 */
export async function stagePersonalCredentialOAuth(
  provider: PersonalCredentialProvider,
  state: string,
  code: string,
  iss?: string,
): Promise<{ state: string; code: string }> {
  const pending = await personalCredentialPendingOAuth().findOneAndDelete({
    _id: state,
    provider,
    staged: { $exists: false },
    expiresAt: { $gt: new Date() },
  })

  if (!pending) {
    throw new AppError(
      400,
      'invalid_state',
      'This authorization request expired or was already used',
    )
  }
  const teamId = pending.teamId
  // Membership can end between starting the flow and approving it. Checked
  // before the code is exchanged, so a departed member's approval grants
  // nothing and stages nothing.
  const membership = teamId ? await getTeamMembership(pending.userId, teamId) : null

  if (teamId && !membership) {
    throw new AppError(
      403,
      'forbidden',
      'You are no longer a member of this team, so its credentials cannot be connected',
    )
  }
  const staged =
    provider === 'robinhood'
      ? await exchangeRobinhoodGrant(pending, code, iss)
      : pending.composioAccountId && teamId && membership && isTeamScoped(provider)
        ? await stagedComposioConnection(
            provider,
            pending.composioAccountId,
            { userId: pending.userId, teamId },
            membership.team.name,
          )
        : await exchangeGrant(provider, pending, code, membership)
  const claimCode = randomBytes(24).toString('base64url')

  await personalCredentialPendingOAuth().insertOne({
    _id: state,
    userId: pending.userId,
    provider,
    codeHash: sha256(claimCode),
    staged,
    expiresAt: new Date(Date.now() + PENDING_TTL_MS),
  })

  return { state, code: claimCode }
}

/** Saves a staged grant for the member who started it, given the callback's one-time code. */
export async function claimPersonalCredential(
  userId: string,
  provider: PersonalCredentialProvider,
  state: string,
  code: string,
): Promise<PersonalCredentialSummary> {
  const ready = await personalCredentialPendingOAuth().findOneAndDelete({
    _id: state,
    provider,
    userId,
    codeHash: sha256(code),
    expiresAt: { $gt: new Date() },
  })

  if (!ready?.staged) {
    throw new AppError(404, 'oauth_not_ready', 'No approved connection is waiting for this request')
  }
  const now = new Date()
  // Switching between a team-client grant and a Composio connection drops the other's fields, and a reconnect clears the flag.
  const other: Record<string, ''> = {
    reconnectRequiredAt: '',
    revokeStartedAt: '',
    ...(ready.staged.composioAccountId ? { encryptedAccessToken: '' } : { composioAccountId: '' }),
  }
  // Reconnecting replaces only the same account: its provider id, or for Composio (whose
  // connected-account id is new each time) its login. Another account of the member is kept.
  // If the profile lookup failed, the shared placeholder is not an account identity.
  const byLogin = { login: ready.staged.login, composioAccountId: { $exists: true } }
  const byId = { providerUserId: ready.staged.providerUserId }
  const toTeamClient = isGoogleProvider(provider) && !ready.staged.composioAccountId
  let same: Filter<PersonalCredential> = byId

  // The team's own Google client also takes over the account's Composio connection.
  if (toTeamClient) same = { $or: [byId, byLogin] }
  else if (ready.staged.composioAccountId && !PLACEHOLDER_LOGINS.has(ready.staged.login))
    same = byLogin
  const owned = {
    userId,
    provider,
    ...(ready.staged.teamId ? { teamId: ready.staged.teamId } : {}),
  }
  const newId = new ObjectId()
  const previous = await personalCredentials().findOneAndUpdate(
    { ...owned, ...same },
    {
      $set: { ...ready.staged, ...signInFields(ready.staged, provider), updatedAt: now },
      $unset: other,
      $setOnInsert: { _id: newId, createdAt: now },
    },
    // A row already on the team's client sorts first: its provider id is unique.
    { upsert: true, returnDocument: 'before', sort: { composioAccountId: 1 } },
  )
  // Earlier versions kept both connections of one account; the Composio one goes now.
  const leftover = toTeamClient
    ? await personalCredentials().findOneAndDelete({ ...owned, ...byLogin })
    : null

  if (leftover) void revokeQuietly(leftover)

  // Google revokes a member's whole grant to one client, so a replaced Google
  // grant (always the same team's client) is left alone: revoking it would end
  // the new one. A replaced Composio connection is its own and is deleted.
  const replacedConnection =
    previous?.composioAccountId && previous.composioAccountId !== ready.staged.composioAccountId

  if (previous && (!isTeamScoped(provider) || replacedConnection)) void revokeQuietly(previous)

  return {
    id: (previous?._id ?? newId).toHexString(),
    provider,
    login: ready.staged.login,
    workspaceName: ready.staged.workspaceName ?? null,
    teamId: ready.staged.teamId ?? null,
    connectedAt: (previous?.createdAt ?? now).toISOString(),
    status: 'connected',
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export { deleteAllPersonalCredentials, deletePersonalCredential } from './revoke'
export * from './handout'
export type { PersonalToken } from './handout'
export * from './team-handout'
