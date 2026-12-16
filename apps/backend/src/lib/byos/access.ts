import { z } from 'zod'

import type { BindingAccess } from '@/models/common'

export type BindingAccessView = {
  memberAllowList: string[]
  ownerUserId: string | null
  updatedAt: Date | null
  updatedBy: string | null
}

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

export function accessView(access: BindingAccess | undefined): BindingAccessView {
  return {
    memberAllowList: normalizeAllowList(access?.memberAllowList),
    ownerUserId: access?.ownerUserId ?? null,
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

export function canUseAllowList(list: string[] | undefined, userId: string): boolean {
  const normalized = normalizeAllowList(list)

  return normalized.includes('*') || normalized.includes(userId)
}

/**
 * A binding no one but its owner may use. Without a recorded owner, a list
 * of at most one member counts as that member's own.
 */
export function isPrivateAccess(access: BindingAccess | undefined): boolean {
  const list = normalizeAllowList(access?.memberAllowList)

  if (list.includes('*')) return false
  const owner = access?.ownerUserId

  return owner ? list.every((id) => id === owner) : list.length <= 1
}

/** Who connected the binding: its recorded owner, or the one member of an older private list. */
export function bindingOwner(access: BindingAccess | undefined): string | undefined {
  if (access?.ownerUserId) return access.ownerUserId
  const list = normalizeAllowList(access?.memberAllowList)

  return list.length === 1 && list[0] !== '*' ? list[0] : undefined
}

/** Admins and the binding's owner may see who it is shared with. */
export function canViewAccess(
  access: BindingAccess | undefined,
  userId: string,
  teamRole: string | undefined,
): boolean {
  return teamRole === 'ADMINISTRATOR' || bindingOwner(access) === userId
}

/** What an access change turns a binding into: its owner's own, or shared with the team. */
export type AccessChange = 'private' | 'team'

/**
 * Its owner manages a private binding; after sharing, only admins manage it.
 * An admin cannot change another member's private binding.
 *
 * Given the change being made, the member who connected the binding may also
 * switch it either way, and only they may make it private, so it is never made
 * private to someone other than the member making it so. An admin may make an
 * unowned binding private, which then becomes theirs.
 */
export function canEditAccess(
  access: BindingAccess | undefined,
  userId: string,
  teamRole: string | undefined,
  change?: AccessChange,
): boolean {
  const owner = bindingOwner(access)

  if (change && owner === userId) return true
  if (change === 'private' && owner) return false
  if (owner === userId && isPrivateAccess(access)) return true
  if (teamRole !== 'ADMINISTRATOR') return false
  // A list emptied before owners were kept is nobody's to protect.
  const unowned = !owner && normalizeAllowList(access?.memberAllowList).length === 0

  return unowned || !isPrivateAccess(access)
}

/**
 * The one rule for every binding: members on the list may use it, and admins
 * may use any binding shared with the team or specific people, but never
 * another member's private one.
 */
export function canUseBinding(
  access: BindingAccess | undefined,
  userId: string,
  teamRole: string | undefined,
): boolean {
  if (teamRole === 'VIEWER' && !isPrivateAccess(access)) return false
  if (canUseAllowList(access?.memberAllowList, userId)) return true

  return teamRole === 'ADMINISTRATOR' && !isPrivateAccess(access)
}

/** A binding is usable only when every principal a request acts for is on its list. */
export function canPrincipalsUseAllowList(
  list: string[] | undefined,
  principals: readonly string[],
): boolean {
  return principals.length > 0 && principals.every((id) => canUseAllowList(list, id))
}

function normalizeAllowList(list: string[] | undefined): string[] {
  if (list === undefined) return [...DEFAULT_ALLOW_LIST]
  if (list.includes('*')) return [...DEFAULT_ALLOW_LIST]

  return Array.from(new Set(list))
}
