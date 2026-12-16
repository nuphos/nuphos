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

/**
 * Mirrors the backend: only the member who connected a binding switches it to
 * personal, and it becomes theirs. They may also share it; admins may share
 * any binding that is not another member's personal one, and may make an
 * unowned one personal, which then becomes theirs.
 */
export function bindingConversions(
  memberAllowList: string[],
  ownerUserId: string | null | undefined,
  userId: string | undefined,
  isAdmin: boolean,
): BindingConversion[] {
  const owner = bindingOwner(memberAllowList, ownerUserId)
  const status = bindingShareStatus(memberAllowList, ownerUserId)
  const isOwner = Boolean(userId) && owner === userId
  const canShare = status !== 'team' && (isOwner || (isAdmin && (status === 'members' || !owner)))
  const canMakePersonal = status !== 'private' && (isOwner || (isAdmin && !owner))

  return [...(canShare ? ['team' as const] : []), ...(canMakePersonal ? ['private' as const] : [])]
}

/** Who the member connecting a binding shares it with, as the bind request sends it. */
export type BindingShare = { mode: 'private' | 'team' | 'members'; memberIds: string[] }

/** The bind request's share for the members picked in the connect dialog. */
export function shareFromAllowList(list: string[]): BindingShare {
  return list.includes('*')
    ? { mode: 'team', memberIds: [] }
    : { mode: 'members', memberIds: list.filter((id) => id !== '*') }
}

/** Who a binding is shared with, as the access editor names it. */
export type BindingShareStatus = 'private' | 'team' | 'members' | 'none'

/**
 * Mirrors the backend's private test: a list of only the owner is private,
 * and without a recorded owner so is a list of one member. An older emptied
 * list is no one's to use, its owner's included.
 */
export function bindingShareStatus(
  memberAllowList: string[],
  ownerUserId: string | null | undefined,
): BindingShareStatus {
  if (memberAllowList.includes('*')) return 'team'
  if (memberAllowList.length === 0) return 'none'
  const isPrivate = ownerUserId
    ? memberAllowList.every((id) => id === ownerUserId)
    : memberAllowList.length <= 1

  return isPrivate ? 'private' : 'members'
}
