/** Who connected the binding: its recorded owner, or the one member of an older private list. */
export function bindingOwner(
  memberAllowList: string[],
  ownerUserId: string | null | undefined,
): string | undefined {
  if (ownerUserId) return ownerUserId

  return memberAllowList.length === 1 && memberAllowList[0] !== '*' ? memberAllowList[0] : undefined
}

/** The connector type a binding can be switched to. */
export type BindingConversion = 'team' | 'private'

/** Only the member who connected a binding switches it, to the other type. */
export function bindingConversions(
  memberAllowList: string[],
  ownerUserId: string | null | undefined,
  userId: string | undefined,
): BindingConversion[] {
  if (!userId || bindingOwner(memberAllowList, ownerUserId) !== userId) return []

  return [bindingShareStatus(memberAllowList, ownerUserId) === 'team' ? 'private' : 'team']
}

/** Who the member connecting a binding shares it with, as the bind request sends it. */
export type BindingShare = { mode: 'private' | 'team' | 'members'; memberIds: string[] }

/** The bind request's share for the members picked in the connect dialog. */
export function shareFromAllowList(list: string[]): BindingShare {
  return list.includes('*')
    ? { mode: 'team', memberIds: [] }
    : { mode: 'members', memberIds: list.filter((id) => id !== '*') }
}

/** A binding's type: its owner's personal connector, or shared with the team. */
export type BindingShareStatus = 'private' | 'team'

/**
 * Mirrors the backend: a list of only the owner is personal, and without a
 * recorded owner so is a list of at most one member. An older list naming
 * anyone else reads as shared, the way the backend converts it.
 */
export function bindingShareStatus(
  memberAllowList: string[],
  ownerUserId: string | null | undefined,
): BindingShareStatus {
  if (memberAllowList.includes('*')) return 'team'
  const isPrivate = ownerUserId
    ? memberAllowList.every((id) => id === ownerUserId)
    : memberAllowList.length <= 1

  return isPrivate ? 'private' : 'team'
}
