// The GitHub and Linear handouts act as the turn's member when they connected an
// account, and as the team when they did not. Only "no account" answers null: a
// connected account without a usable token fails the request, so the call never
// switches to the team identity on its own. The team identity stays available
// through `identity=team` or the conversation's credential selection.
import { getDefaultClientCredentials } from '@/lib/byos/linear'
import { AppError } from '@/lib/errors'
import { personalCredentials } from '@/models'

import { accountRequired } from './choose'
import { githubOAuthClient, githubUserInstallationIds } from './github'
import { personalTokenOf } from './handout'

import type { PersonalToken } from './handout'
import type { PersonalCredential } from '@/models'

/** The member's account needs reconnecting before it can act again. */
export const reconnectRequired = (docs: PersonalCredential[]) =>
  new AppError(
    409,
    'personal_credential_reconnect_required',
    'The connected account must be reconnected in Connectors. To act as the team instead, ask for identity=team',
    { accounts: docs.map((doc) => ({ id: doc._id.toHexString(), login: doc.login })) },
  )

/** The provider could not refresh the member's token right now: retry later. */
export const refreshUnavailable = () =>
  new AppError(
    503,
    'personal_credential_refresh_unavailable',
    'Could not refresh the connected account right now. Try again shortly',
  )

/**
 * This server has no OAuth client to refresh the member's token with. Retrying does not help: the
 * operator has to configure the client, or the call can act as the team instead.
 */
export const refreshNotConfigured = (provider: 'github' | 'linear') =>
  new AppError(
    501,
    'personal_credential_not_configured',
    `Refreshing a connected ${provider === 'github' ? 'GitHub' : 'Linear'} account is not configured on this server. To act as the team instead, ask for identity=team`,
  )

type Usable = PersonalToken | 'reconnect' | 'unavailable' | 'not_configured' | 'disconnected'

const hasRefreshClient = (provider: PersonalCredential['provider']) =>
  (provider === 'github' ? githubOAuthClient() : getDefaultClientCredentials()) !== null

/** The account's token, or why there is none. */
async function usableToken(doc: PersonalCredential): Promise<Usable> {
  const current = await personalTokenOf(doc)

  if (current) return current
  // Re-read the row: an account disconnected in the meantime counts as not connected.
  const latest = await personalCredentials().findOne({ _id: doc._id })

  if (!latest) return 'disconnected'
  if (latest.reconnectRequiredAt || !latest.encryptedAccessToken) return 'reconnect'
  // An expired token with nothing to refresh it with waits for a reconnect too.
  if (!latest.encryptedRefreshToken) return 'reconnect'
  if (!hasRefreshClient(latest.provider)) return 'not_configured'

  return 'unavailable'
}

const installationAccess = new Map<string, number>()
const INSTALLATION_ACCESS_TTL_MS = 10 * 60 * 1000

/**
 * The sender's GitHub token, when they connected an account that can see this installation. The
 * installation picks the account: several that can see it, and none named, is a 409. An account
 * awaiting a reconnect does not block another that can see the installation; one whose refresh
 * failed for a transient reason does, because its access is unknown.
 */
export async function personalGithubToken(
  userId: string,
  installationId: number,
): Promise<PersonalToken | null> {
  const docs = await personalCredentials().find({ userId, provider: 'github' }).toArray()
  const reaching: { doc: PersonalCredential; current: PersonalToken }[] = []
  const stale: PersonalCredential[] = []

  for (const doc of docs) {
    const current = await usableToken(doc)

    if (current === 'disconnected') continue
    if (current === 'unavailable') throw refreshUnavailable()
    if (current === 'not_configured') throw refreshNotConfigured('github')
    if (current === 'reconnect') {
      stale.push(doc)
      continue
    }
    if (await seesInstallation(doc, current.token, installationId)) {
      reaching.push({ doc, current })
    }
  }
  if (reaching.length > 1) throw accountRequired(reaching.map(({ doc }) => doc))
  if (reaching[0]) return reaching[0].current
  if (stale.length > 0) throw reconnectRequired(stale)

  return null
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
 * The sender's Linear token, when they connected the same workspace as this binding. Several
 * logins of one workspace are tried in stored order and the first usable one serves; one awaiting
 * a reconnect is skipped, one whose refresh failed for a transient reason stops the call.
 */
export async function personalLinearToken(
  userId: string,
  workspaceId: string,
): Promise<PersonalToken | null> {
  const docs = await personalCredentials().find({ userId, provider: 'linear' }).toArray()
  const stale: PersonalCredential[] = []

  for (const doc of docs.filter((candidate) => candidate.workspaceId === workspaceId)) {
    const current = await usableToken(doc)

    if (current === 'disconnected') continue
    if (current === 'unavailable') throw refreshUnavailable()
    if (current === 'not_configured') throw refreshNotConfigured('linear')
    if (current === 'reconnect') {
      stale.push(doc)
      continue
    }

    return current
  }
  if (stale.length > 0) throw reconnectRequired(stale)

  return null
}
