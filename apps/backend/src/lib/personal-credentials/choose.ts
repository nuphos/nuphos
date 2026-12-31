import { AppError } from '@/lib/errors'

import type { PersonalCredential } from '@/models'

/** Several accounts qualify and the call named none: list them, never pick one. */
export const accountRequired = (docs: PersonalCredential[]) =>
  new AppError(
    409,
    'personal_credential_account_required',
    'Several accounts are connected: ask which one to use, then name it with connectionId',
    { accounts: docs.map((doc) => ({ id: doc._id.toHexString(), login: doc.login })) },
  )

/**
 * The account `connectionId` names, or the one allowed account; an account that needs reconnecting
 * is only chosen by name. A Composio connection kept for a Trigger gives way to the same account
 * connected through the team's client. Several and none named is a 409.
 */
export function chooseCredential(
  docs: PersonalCredential[],
  connectionId?: string,
): PersonalCredential | null {
  if (connectionId) {
    const named = docs.find((doc) => doc._id.toHexString() === connectionId)

    if (!named) {
      throw new AppError(
        404,
        'personal_credential_account_not_found',
        'No such connected account for this member',
      )
    }

    return named
  }
  const live = docs.filter((doc) => !doc.reconnectRequiredAt)
  const direct = new Set(live.filter((doc) => !doc.composioAccountId).map((doc) => doc.login))
  const accounts = live.filter((doc) => !doc.composioAccountId || !direct.has(doc.login))

  if (accounts.length > 1) throw accountRequired(accounts)

  return accounts[0] ?? null
}
