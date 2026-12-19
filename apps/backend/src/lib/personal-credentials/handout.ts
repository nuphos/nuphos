// The agent's GitHub and Linear handouts call personalGithubToken /
// personalLinearToken with the turn's sender and fall back to the team token
// when they return null. Gmail and Google Drive have no team token: their
// handout returns personalGoogleToken or nothing. Refreshes rotate the stored
// grant in place.
import { config } from '@/config'
import { credentialSource, getConversationBySessionId } from '@/lib/agent/db'
import { getDefaultClientCredentials } from '@/lib/byos/linear'
import { refreshTokens } from '@/lib/byos/linear-oauth'
import {
  personalCredentialSubject,
  verifyPreviewMcpToken,
} from '@/lib/claude-code-preview/mcp-token'
import { logError } from '@/lib/observability'
import { CUSTOM_MCP_PROVIDER, personalCredentials } from '@/models'

import { accountRequired, chooseCredential } from './choose'
import { githubUserInstallationIds, refreshGithubToken } from './github'
import { isGoogleProvider, refreshGoogleToken, teamGoogleClient } from './google'
import { refreshOAuth21Token } from './oauth21'
import { resolveOAuth21ClientCredentials } from './oauth21-client-resolve'
import { open, seal } from './seal'

import type { ProviderTokens } from './github'
import type { GoogleProvider } from './google'
import type { MicrosoftProvider } from './microsoft'
import type { PersonalCredential, PersonalCredentialProvider } from '@/models'

export type PersonalToken = { token: string; expiresAt: Date | null; login: string }

const refreshing = new Map<string, Promise<PersonalToken | null>>()

function stillFresh(expiresAt: Date | null): boolean {
  return expiresAt === null || expiresAt.getTime() - 5 * 60_000 > Date.now()
}

/**
 * The provider's token endpoint refused the grant (e.g. Google `invalid_grant`,
 * a revoked token), as opposed to a network error, a 5xx, or a rate limit.
 */
function refused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status

  return typeof status === 'number' && status >= 400 && status < 500 && ![408, 429].includes(status)
}

async function refresh(doc: PersonalCredential): Promise<PersonalToken | null> {
  if (!doc.encryptedRefreshToken) return null
  const refreshToken = open(doc.provider, doc.encryptedRefreshToken)
  let tokens: ProviderTokens

  try {
    if (doc.oauth) {
      const client = await resolveOAuth21ClientCredentials(doc)

      if (!client) return null
      tokens = await refreshOAuth21Token({
        tokenEndpoint: doc.oauth.tokenEndpoint,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        authMethod: doc.oauth.tokenEndpointAuthMethod,
        refreshToken,
        resource: doc.oauth.resource,
      })
    } else if (doc.provider === 'github') {
      tokens = await refreshGithubToken(refreshToken)
    } else if (isGoogleProvider(doc.provider)) {
      const client = doc.teamId ? await teamGoogleClient(doc.teamId) : null

      // Without the team's client there is nothing to refresh with yet.
      if (!client) return null
      tokens = await refreshGoogleToken(client, refreshToken)
    } else {
      const client = getDefaultClientCredentials()

      if (!client) return null
      tokens = await refreshTokens(client.clientId, client.clientSecret, refreshToken)
    }
  } catch (error) {
    // Another replica may have rotated the refresh token first.
    const latest = await personalCredentials().findOne({ _id: doc._id })

    if (
      latest?.encryptedAccessToken &&
      stillFresh(latest.accessTokenExpiresAt) &&
      latest.updatedAt > doc.updatedAt
    ) {
      return {
        token: open(latest.provider, latest.encryptedAccessToken),
        expiresAt: latest.accessTokenExpiresAt,
        login: latest.login,
      }
    }
    logError('personal_credential.refresh_failed', error, { provider: doc.provider })
    // A refused grant is flagged, not deleted: nothing refreshes it again until the member
    // reconnects. The updatedAt guard leaves a grant another replica just rotated alone.
    if (refused(error)) {
      await personalCredentials().updateOne(
        { _id: doc._id, updatedAt: doc.updatedAt },
        { $set: { reconnectRequiredAt: new Date() } },
      )
    }

    return null
  }
  await personalCredentials().updateOne(
    { _id: doc._id },
    {
      $set: {
        encryptedAccessToken: seal(doc.provider, tokens.accessToken),
        encryptedRefreshToken: tokens.refreshToken
          ? seal(doc.provider, tokens.refreshToken)
          : doc.encryptedRefreshToken,
        accessTokenExpiresAt: tokens.expiresAt,
        updatedAt: new Date(),
      },
    },
  )

  return { token: tokens.accessToken, expiresAt: tokens.expiresAt, login: doc.login }
}

async function currentToken(doc: PersonalCredential): Promise<PersonalToken | null> {
  // A Composio connection keeps its Google grant at Composio: there is no token to hand out.
  if (!doc.encryptedAccessToken || doc.reconnectRequiredAt) return null
  if (stillFresh(doc.accessTokenExpiresAt)) {
    return {
      token: open(doc.provider, doc.encryptedAccessToken),
      expiresAt: doc.accessTokenExpiresAt,
      login: doc.login,
    }
  }
  const key = doc._id.toHexString()
  const inflight = refreshing.get(key) ?? refresh(doc).finally(() => refreshing.delete(key))

  refreshing.set(key, inflight)

  return inflight
}

const installationAccess = new Map<string, number>()
const INSTALLATION_ACCESS_TTL_MS = 10 * 60 * 1000

/**
 * The sender's GitHub token, when they connected an account that can see this installation. The
 * installation picks the account: several that can see it, and none named, is a 409.
 */
export async function personalGithubToken(
  userId: string,
  installationId: number,
): Promise<PersonalToken | null> {
  const docs = await personalCredentials().find({ userId, provider: 'github' }).toArray()
  const reaching: { doc: PersonalCredential; current: PersonalToken }[] = []

  for (const doc of docs) {
    const current = await currentToken(doc)

    if (current && (await seesInstallation(doc, current.token, installationId))) {
      reaching.push({ doc, current })
    }
  }
  if (reaching.length > 1) throw accountRequired(reaching.map(({ doc }) => doc))

  return reaching[0]?.current ?? null
}

async function seesInstallation(
  doc: PersonalCredential,
  token: string,
  installationId: number,
): Promise<boolean> {
  const key = `${doc._id.toHexString()}:${String(installationId)}`

  if ((installationAccess.get(key) ?? 0) > Date.now()) return true
  // A failed lookup fails the request: answering with the team identity would
  // silently act as the App instead of the member.
  const visible = await githubUserInstallationIds(token)

  if (!visible.includes(installationId)) return false
  installationAccess.set(key, Date.now() + INSTALLATION_ACCESS_TTL_MS)

  return true
}

/**
 * The member's own GitHub or Linear token, for a conversation with no team binding to go through.
 * With several accounts the call names one with `connectionId`.
 */
export async function personalOwnToken(
  userId: string,
  provider: 'github' | 'linear',
  connectionId?: string,
): Promise<PersonalToken | null> {
  const docs = await personalCredentials().find({ userId, provider }).toArray()
  const doc = chooseCredential(docs, connectionId)

  return doc ? currentToken(doc) : null
}

/**
 * The member's own Personal Credentials, as the selector offers them. A Google
 * grant belongs to the team whose client issued it, so only that team offers it.
 */
export async function ownPersonalCredentialOptions(userId: string, teamId: string) {
  const docs = await personalCredentials()
    .find({ userId }, { projection: { provider: 1, login: 1, teamId: 1, reconnectRequiredAt: 1 } })
    .toArray()

  return docs
    .filter(
      (doc): doc is typeof doc & { provider: PersonalCredentialProvider } =>
        doc.provider !== CUSTOM_MCP_PROVIDER &&
        (doc.provider !== 'robinhood' || config.agent.robinhoodMcpEnabled) &&
        (!doc.teamId || doc.teamId === teamId),
    )
    .map((doc) => ({
      id: doc._id.toHexString(),
      provider: doc.provider,
      login: doc.login,
      status: doc.reconnectRequiredAt ? ('reconnect_required' as const) : ('connected' as const),
    }))
}

/** The sender's Linear token, when they connected the same workspace as this binding. */
export async function personalLinearToken(
  userId: string,
  workspaceId: string,
): Promise<PersonalToken | null> {
  const docs = await personalCredentials().find({ userId, provider: 'linear' }).toArray()
  const doc = docs.find((candidate) => candidate.workspaceId === workspaceId)

  return doc ? currentToken(doc) : null
}

/**
 * The member's Google account for one call: the one named by `connectionId`, or the only one
 * connected through this team. Several and none named is an error that lists them: nothing is
 * picked for the caller, and only the member's own accounts are ever considered.
 */
export async function teamCredentialFor(
  userId: string,
  provider: GoogleProvider | MicrosoftProvider,
  teamId: string,
  connectionId?: string,
  viaComposio = false,
): Promise<PersonalCredential | null> {
  // Composio runs only the accounts connected through it, so a direct account never counts there.
  const docs = await personalCredentials()
    .find({
      userId,
      provider,
      teamId,
      ...(viaComposio && { composioAccountId: { $exists: true } }),
    })
    .toArray()

  return chooseCredential(docs, connectionId)
}

/** Returns the current (or freshly refreshed) access token for a stored PersonalCredential. */
export const personalTokenOf = currentToken

/** The token of an already resolved Google account. */
export const personalGoogleTokenOf = currentToken

/** The member's own Gmail or Google Drive token, when they connected it through this team. */
export async function personalGoogleToken(
  userId: string,
  provider: GoogleProvider,
  teamId: string,
  connectionId?: string,
): Promise<PersonalToken | null> {
  const doc = await teamCredentialFor(userId, provider, teamId, connectionId)

  return doc ? currentToken(doc) : null
}

/**
 * The member whose Personal Credential this handout uses, or null for the team identity: the agent asked for it (`identity=team`), or the conversation's
 * credential selection has the team act for this provider.
 */
export async function personalCredentialSubjectFor(
  provider: 'github' | 'linear',
  authorization: string | undefined,
  identity?: string,
): Promise<{ userId: string } | null> {
  const subject = personalCredentialSubject(authorization, identity)
  const sessionId = subject
    ? verifyPreviewMcpToken(authorization!.slice('Bearer '.length))?.sid
    : null

  if (!subject || !sessionId) return null
  const found = await getConversationBySessionId(sessionId)
  const conversation = found && (await credentialSource(found))

  return conversation?.credentialAccess?.teamIdentity?.includes(provider)
    ? null
    : { userId: subject }
}
