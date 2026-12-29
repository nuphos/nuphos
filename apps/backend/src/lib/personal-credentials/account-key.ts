import { createHash, randomUUID } from 'node:crypto'

import { CUSTOM_MCP_PROVIDER } from '@/models/personal-credentials'

import type { PersonalCredential } from '@/models/personal-credentials'

type AccountFields = Pick<
  PersonalCredential,
  'provider' | 'providerUserId' | 'login' | 'composioAccountId'
>

/** Stored as the login when a provider's profile lookup failed, so they name no account. */
export const PLACEHOLDER_LOGINS = new Set(['Google account', 'Microsoft account'])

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
