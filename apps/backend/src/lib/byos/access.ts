import { z } from 'zod'

import type { BindingAccess } from '@/models/common'

export type BindingAccessView = {
  memberAllowList: string[]
  ownerUserId: string | null
  updatedAt: Date | null
  updatedBy: string | null
}

/** The part of a binding's access that decides who may use it. */
type AccessState = { memberAllowList?: string[]; ownerUserId?: string }

const DEFAULT_ALLOW_LIST = ['*']
const MAX_ALLOW_LIST_ENTRIES = 500

export const allowListSchema = z
  .array(z.string().min(1).max(128))
  .max(MAX_ALLOW_LIST_ENTRIES, `Allow list cannot exceed ${String(MAX_ALLOW_LIST_ENTRIES)} entries`)
  .superRefine((list, ctx) => {
    if (list.includes('*') && list.length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "'*' must be the only value when present",
      })
    }
  })

export const bindingAccessUpdateSchema = z.object({
  memberAllowList: allowListSchema,
})

export function createDefaultAccess(userId: string, now = new Date()): BindingAccess {
  return {
    memberAllowList: [...DEFAULT_ALLOW_LIST],
    updatedAt: now,
    updatedBy: userId,
  }
}

/**
 * Default access for bindings whose credential cannot be scoped down on the
 * provider side, so the blast radius of a leak is the whole account (Upstash:
 * a Management API key has no scopes, and can read/write every database's data
 * via its rest_token). Those start closed — only the binder — instead of the
 * `['*']` every-member default.
 *
 * Admins are not baked in here either: a binding only its binder may use is
 * private, and `canUseBinding` gives admins no way into it.
 */
export function createBinderOnlyAccess(userId: string, now = new Date()): BindingAccess {
  return {
    memberAllowList: [userId],
    ownerUserId: userId,
    updatedAt: now,
    updatedBy: userId,
  }
}

/**
 * A binding as one of its two types: its owner's personal one, or shared with
 * the team. An older list naming other members is shown as its owner's alone,
 * as `canUseAccess` reads it. A list with no owner, emptied or naming several
 * members, is no one's, so it reads as shared, though no one can use it.
 */
export function accessView(access: BindingAccess | undefined): BindingAccessView {
  const owner = bindingOwner(access)

  return {
    memberAllowList:
      isPrivateAccess(access) && owner
        ? normalizeAllowList(access?.memberAllowList).filter((id) => id === owner)
        : ['*'],
    ownerUserId: owner ?? null,
    updatedAt: access?.updatedAt ?? null,
    updatedBy: access?.updatedBy ?? null,
  }
}

export function normalizeAccessInput(
  input: {
    memberAllowList: string[]
  },
  userId: string,
  now = new Date(),
  ownerUserId?: string,
): BindingAccess {
  return {
    memberAllowList: normalizeAllowList(input.memberAllowList),
    ...(ownerUserId ? { ownerUserId } : {}),
    updatedAt: now,
    updatedBy: userId,
  }
}

/**
 * Whether a member may use a binding, by its two states and not by role:
 * anyone may use one shared with the team, and only its owner a private one,
 * while the list still names them. A list emptied of its owner, or one naming
 * several members with no owner recorded, leaves the binding usable by no one.
 */
export function canUseAccess(access: AccessState | undefined, userId: string): boolean {
  if (!isPrivateAccess(access)) return true

  return (
    bindingOwner(access) === userId && normalizeAllowList(access?.memberAllowList).includes(userId)
  )
}

/**
 * A binding no one but its owner may use: any list without `'*'`. An older
 * list naming other members counts too, so a server that never ran
 * retire-binding-member-lists fails closed: no one it named besides the owner
 * gains or keeps a way in until that script shares the binding with the team.
 */
export function isPrivateAccess(access: AccessState | undefined): boolean {
  return !normalizeAllowList(access?.memberAllowList).includes('*')
}

/**
 * Whether a stored list names anyone besides its owner, or several members
 * without one: a list chosen members were given before #7212, which
 * retire-binding-member-lists turns into a shared binding.
 */
export function namesOthers(access: AccessState | undefined): boolean {
  const list = access?.memberAllowList

  if (!Array.isArray(list) || list.includes('*')) return false
  const members = new Set(list)
  const owner = access?.ownerUserId

  return owner ? [...members].some((id) => id !== owner) : members.size > 1
}

/** Who connected the binding: its recorded owner, or the one member of an older private list. */
export function bindingOwner(access: AccessState | undefined): string | undefined {
  if (access?.ownerUserId) return access.ownerUserId
  const list = normalizeAllowList(access?.memberAllowList)

  return list.length === 1 && list[0] !== '*' ? list[0] : undefined
}

/**
 * Everyone in the team sees a shared binding; only its owner sees a personal
 * one. Admins get no exception. An emptied list with no owner belongs to no
 * one, so everyone sees it, no one can use it, and an Admin can disconnect it.
 * An older list naming other members reads the same way: its owner may have
 * left the team before retire-binding-member-lists ran, so an Admin must still
 * be able to find it and disconnect it. No one but its owner can use it.
 */
export function canSeeBinding(access: BindingAccess | undefined, userId: string): boolean {
  return (
    !isPrivateAccess(access) || namesOthers(access) || (bindingOwner(access) ?? userId) === userId
  )
}

/** The bindings in `items` that `canSeeBinding` lets this member see. */
export function visibleBindings<T extends { access?: BindingAccess }>(
  items: readonly T[] | undefined,
  userId: string,
): T[] {
  return (items ?? []).filter((item) => canSeeBinding(item.access, userId))
}

/** Only the member who connected a binding may switch it between personal and shared. */
export function canEditAccess(access: BindingAccess | undefined, userId: string): boolean {
  return bindingOwner(access) === userId
}

/**
 * Its owner may disconnect a personal binding, and an admin a shared one or
 * one with no owner. An older list naming other members, which the script has
 * not yet shared with the team, may also be disconnected by an admin, because
 * its owner may have left and no one else could remove it. Otherwise an admin could disconnect a member's personal
 * cloud binding and connect the same role again as their own.
 */
export function canDisconnectBinding(
  access: BindingAccess | undefined,
  userId: string,
  teamRole: string | undefined,
): boolean {
  const owner = bindingOwner(access)

  if (isPrivateAccess(access) && owner) {
    if (owner === userId) return true
    if (!namesOthers(access)) return false
  }

  return teamRole === 'ADMINISTRATOR'
}

/**
 * The one rule for every binding: every member but a Viewer may use one
 * shared with the team, and only its owner a private one. Admins get no
 * exception either way.
 */
export function canUseBinding(
  access: BindingAccess | undefined,
  userId: string,
  teamRole: string | undefined,
): boolean {
  if (teamRole === 'VIEWER' && !isPrivateAccess(access)) return false

  return canUseAccess(access, userId)
}

/**
 * The access of a binding that has no list of its own: closed, not shared with
 * the team. Trello and a few others treat a missing list this way, so the
 * credential picker and the route check must both read it through this.
 */
export function closedWithoutList(access: BindingAccess | undefined): BindingAccess {
  return {
    updatedAt: new Date(0),
    updatedBy: '',
    ...access,
    memberAllowList: access?.memberAllowList ?? [],
  }
}

/** A binding is usable only when every principal a request acts for may use it. */
export function canPrincipalsUseAccess(
  access: AccessState | undefined,
  principals: readonly string[],
): boolean {
  return principals.length > 0 && principals.every((id) => canUseAccess(access, id))
}

function normalizeAllowList(list: string[] | undefined): string[] {
  if (list === undefined) return [...DEFAULT_ALLOW_LIST]
  if (list.includes('*')) return [...DEFAULT_ALLOW_LIST]

  return Array.from(new Set(list))
}
