import { ObjectId } from 'mongodb'

import { pauseComposioTriggersForAccount } from '@/lib/agent/trigger-service/composio'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'
import { CUSTOM_MCP_PROVIDER, personalCredentials } from '@/models'

import { deleteComposioAccount } from './composio'
import { revokeGithubToken } from './github'
import { GOOGLE_PROVIDERS, GoogleRevokeError, isGoogleProvider, revokeGoogleToken } from './google'
import { revokeOAuth21Token } from './oauth21'
import { resolveOAuth21ClientCredentials } from './oauth21-client-resolve'
import { open } from './seal'
import { isTeamScoped } from './team-scoped'

import type { PersonalCredential, PersonalCredentialProvider } from '@/models'
import type { Filter } from 'mongodb'

const LINEAR_REVOKE_URL = 'https://api.linear.app/oauth/revoke'

async function revokeAtProvider(doc: PersonalCredential): Promise<void> {
  if (doc.composioAccountId) {
    // Pausing is best effort: the connection is deleted either way, and an
    // event for a deleted account no longer matches its credential.
    await pauseComposioTriggersForAccount(
      doc.composioAccountId,
      'The account this Trigger watched was disconnected. The Trigger was paused.',
    ).catch((error: unknown) => {
      logError('composio_trigger.pause_on_disconnect_failed', error, { provider: doc.provider })
    })

    return deleteComposioAccount(doc.composioAccountId)
  }
  if (isGoogleProvider(doc.provider)) {
    // The refresh token holds the grant. The access token has usually expired by now, and
    // Google answers an expired one with invalid_token without ending anything.
    const sealed = doc.encryptedRefreshToken ?? doc.encryptedAccessToken

    if (!sealed) return

    return revokeGoogleToken(open(doc.provider, sealed))
  }
  if (!doc.encryptedAccessToken) return
  const token = open(doc.provider, doc.encryptedAccessToken)

  if (doc.oauth) {
    if (!doc.oauth.revocationEndpoint) return
    const client = await resolveOAuth21ClientCredentials(doc)

    if (!client) return

    return revokeOAuth21Token({
      revocationEndpoint: doc.oauth.revocationEndpoint,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      authMethod: doc.oauth.tokenEndpointAuthMethod,
      token,
    })
  }
  if (doc.provider === 'github') return revokeGithubToken(token)
  await fetch(LINEAR_REVOKE_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  })
}

/** Best-effort: deletes the grant at its provider. */
export async function revokeQuietly(doc: PersonalCredential): Promise<void> {
  await revokeConfirmed(doc)
}

/**
 * Deletes the grant at its provider and tells whether it is gone there. Only a Google answer
 * that may change on a retry (network error, 429, 5xx) counts as not revoked, so the caller
 * keeps the stored token to try again. Any other failure is logged: retrying could not end
 * the grant either.
 */
export async function revokeConfirmed(doc: PersonalCredential): Promise<boolean> {
  try {
    await revokeAtProvider(doc)

    return true
  } catch (error) {
    const retryable = error instanceof GoogleRevokeError && error.retryable

    logError('personal_credential.revoke_failed', error, { provider: doc.provider, retryable })

    return !retryable
  }
}

export const googleRevokeFailed = () =>
  new AppError(
    502,
    'google_revoke_failed',
    'Google did not confirm that access was revoked. Try again.',
  )

/**
 * Removes one of a member's connections. A member may hold several accounts of a provider, so
 * removing one names the connection when there is more than one. Google accounts are per team.
 */
export async function deletePersonalCredential(
  userId: string,
  provider: PersonalCredentialProvider,
  teamId?: string,
  connectionId?: string,
): Promise<void> {
  if (connectionId && !ObjectId.isValid(connectionId)) {
    throw new AppError(404, 'personal_credential_account_not_found', 'No such connected account')
  }
  const filter = {
    userId,
    provider,
    ...(isTeamScoped(provider) ? { teamId } : {}),
    ...(connectionId ? { _id: ObjectId.createFromHexString(connectionId) } : {}),
  }

  if (!connectionId && (await personalCredentials().countDocuments(filter)) > 1) {
    throw new AppError(
      409,
      'personal_credential_account_required',
      'Several accounts are connected: name the one to disconnect with connectionId',
    )
  }
  if (isGoogleProvider(provider)) return endGoogleCredential(filter)
  const doc = await personalCredentials().findOneAndDelete(filter)

  if (doc) await revokeQuietly(doc)
}

/**
 * Ends a Google connection. It stays visible while Google is asked, marked as being revoked,
 * so a team changing its client meanwhile still finds and ends it. It is forgotten only once
 * Google confirmed. A grant Google could not confirm stays as it was, for a retry.
 */
async function endGoogleCredential(filter: Filter<PersonalCredential>): Promise<void> {
  const mark = new Date()
  const doc = await personalCredentials().findOneAndUpdate(
    filter,
    { $set: { revokeStartedAt: mark } },
    { returnDocument: 'after' },
  )

  if (!doc) return
  // A reconnect in the meantime clears the mark, and that newer grant is left alone. A token
  // refresh does not touch it, so the grant being revoked is still found and forgotten.
  const same = { _id: doc._id, revokeStartedAt: mark }

  // One Google revoke ends both grants of that Google account from the team's client, so keep
  // it while another provider of the same account remains. Each Composio connection is its own
  // and always goes. A sibling being disconnected at the same time does not count, so the last
  // two disconnected together still revoke.
  if (
    !doc.composioAccountId &&
    (await personalCredentials().countDocuments({
      _id: { $ne: doc._id },
      userId: doc.userId,
      teamId: doc.teamId,
      providerUserId: doc.providerUserId,
      provider: { $in: [...GOOGLE_PROVIDERS] },
      revokeStartedAt: { $exists: false },
    }))
  ) {
    await personalCredentials().deleteOne(same)

    return
  }
  if (await revokeConfirmed(doc)) {
    await personalCredentials().deleteOne(same)

    return
  }
  // Keep the token, so disconnecting again can still end the grant at Google.
  await personalCredentials().updateOne(same, { $unset: { revokeStartedAt: '' } })
  throw googleRevokeFailed()
}

export async function deleteAllPersonalCredentials(userId: string): Promise<void> {
  const docs = await personalCredentials()
    .find({ userId }, { projection: { provider: 1, teamId: 1 } })
    .toArray()

  let failure: Error | undefined

  // In turn, so the last Google grant of each team still sees it is the last and revokes.
  // A grant Google did not confirm stays for a retry, and the others still go.
  for (const doc of docs) {
    if (doc.provider === CUSTOM_MCP_PROVIDER) {
      const deleted = await personalCredentials().findOneAndDelete({ _id: doc._id, userId })

      if (deleted) await revokeQuietly(deleted)
      continue
    }
    try {
      await deletePersonalCredential(userId, doc.provider, doc.teamId, doc._id.toHexString())
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error(String(error))
    }
  }
  if (failure) throw failure
}
