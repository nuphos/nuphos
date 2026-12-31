import { createHash, randomUUID } from 'node:crypto'

import { agentTriggers } from '@/lib/agent/trigger-db'
import { CUSTOM_MCP_PROVIDER } from '@/models/personal-credentials'

import { isGoogleProvider } from './google'

import type { PersonalCredential } from '@/models/personal-credentials'
import type { Filter } from 'mongodb'

type AccountFields = Pick<
  PersonalCredential,
  'provider' | 'providerUserId' | 'login' | 'composioAccountId'
>

/** Stored as the login when a provider's profile lookup failed, so they name no account. */
const PLACEHOLDER_LOGINS = new Set(['Google account', 'Microsoft account'])

/** What the provider calls this account, the same on every sign-in to it; undefined if unknown. */
function recognisedAccount(row: AccountFields): string | undefined {
  // An MCP server does not say who signed in.
  if (row.provider === CUSTOM_MCP_PROVIDER) return undefined
  // Composio's connected-account id is new on each connection; the login is not.
  if (row.composioAccountId)
    return PLACEHOLDER_LOGINS.has(row.login) ? undefined : `login:${row.login}`
  // Without a `sub` in its token, Robinhood's id is made from the Nuphos user.
  if (row.provider === 'robinhood' && row.providerUserId.startsWith('robinhood:')) return undefined

  return `id:${row.providerUserId}`
}

/**
 * Names the account behind a personal credential. The key stays the same when
 * its owner disconnects the account and connects it again, and differs for
 * another account, which a row id does not do. An account the provider does
 * not identify gets a new key with each sign-in. Refreshing a token never
 * changes the key.
 */
export function accountKeyOf(
  row: AccountFields & Pick<PersonalCredential, '_id' | 'userId' | 'signInId'>,
): string {
  const account = recognisedAccount(row) ?? `sign-in:${row.signInId ?? row._id.toHexString()}`

  return createHash('sha256')
    .update(JSON.stringify([row.userId, row.provider, account]))
    .digest('hex')
}

/** The fields a new sign-in stores so that `accountKeyOf` can tell it from the one before. */
export function signInFields(
  staged: Omit<AccountFields, 'provider'>,
  provider: AccountFields['provider'],
) {
  return recognisedAccount({ ...staged, provider }) === undefined ? { signInId: randomUUID() } : {}
}

/**
 * The rows a new sign-in replaces: only the same account's, so another account of the member is
 * kept. `same` is the row it updates. A sign-in through the team's Google client also takes over
 * the account's Composio connection, and `composio` finds one left beside an own row.
 */
export async function rowsReplacedBy(
  userId: string,
  staged: Omit<AccountFields, 'provider'>,
  provider: AccountFields['provider'],
): Promise<{ same: Filter<PersonalCredential>; composio?: Filter<PersonalCredential> }> {
  const byId = { providerUserId: staged.providerUserId }
  // Composio's id is new on each connection, so the login finds it.
  const byLogin = { login: staged.login, composioAccountId: { $exists: true } }

  // If the profile lookup failed, the shared placeholder is not an account identity.
  if (staged.composioAccountId)
    return { same: PLACEHOLDER_LOGINS.has(staged.login) ? byId : byLogin }
  if (!isGoogleProvider(provider)) return { same: byId }
  // A Trigger works only with the Composio connection it was made with, so that one stays. A
  // paused Trigger counts too: it can resume.
  const inUse = await agentTriggers().distinct('composio.connectedAccountId', {
    userId,
    triggerType: 'composio',
  })
  const composio = { ...byLogin, composioAccountId: { $exists: true, $nin: inUse } }

  return { same: { $or: [byId, composio] }, composio }
}

/** Two first sign-ins to one account can both try to insert it; the later one then updates it. */
export async function retryOnDuplicate<T>(upsert: () => Promise<T>): Promise<T> {
  try {
    return await upsert()
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error

    return upsert()
  }
}
