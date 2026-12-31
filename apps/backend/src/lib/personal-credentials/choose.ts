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
 * One team's connections without the Composio ones whose account is also connected through the
 * team's client: such a connection is kept only for the Triggers made with it.
 */
export function withoutKeptForTriggers<
  T extends Pick<PersonalCredential, 'provider' | 'login' | 'composioAccountId'>,
>(docs: T[]): T[] {
  const keyOf = (doc: T) => `${doc.provider} ${doc.login}`
  const direct = new Set(docs.filter((doc) => !doc.composioAccountId).map(keyOf))

  return docs.filter((doc) => !doc.composioAccountId || !direct.has(keyOf(doc)))
}

/**
 * The account `connectionId` names, or the one allowed account; an account that needs reconnecting
 * is only chosen by name. Several and none named is a 409.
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

  if (live.length > 1) throw accountRequired(live)

  return live[0] ?? null
}
