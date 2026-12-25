import { z } from 'zod'

import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

import type { TeamAuthVariables } from '@/middleware/auth/types'
import type { BindingAccess, BindingShareChoice } from '@/models'
import type { Context } from 'hono'

/**
 * Who the member connecting a binding shares it with: only them, or the team.
 * Clients released before #7212 still send `members`, with only the connecting
 * member's own id for a private binding. That still connects as private; a list
 * naming anyone else is refused, the same way `PUT …/access` refuses it.
 */
export const bindingShareSchema = z.object({
  mode: z.enum(['private', 'team', 'members']),
  memberIds: z.array(z.string().min(1).max(128)).max(500).optional(),
})

export type BindingShare = BindingShareChoice

/**
 * The share to store for a parsed choice. A retired `members` choice of only the
 * connecting member (or nobody) connects as private; naming anyone else is a 400.
 */
export function bindingShareOf(
  share: z.infer<typeof bindingShareSchema>,
  c: Context<{ Variables: TeamAuthVariables }>,
): BindingShare {
  if (share.mode !== 'members') return { mode: share.mode }
  const userId = c.get('userId')

  if (share.memberIds?.some((id) => id !== userId)) {
    logEvent('warn', 'byos.binding.share_members_refused', { teamId: c.get('teamId'), userId })
    throw new AppError(
      400,
      'binding_members_retired',
      'A binding can be private or shared with the whole team. Choose one of those; sharing with chosen members is no longer available.',
    )
  }

  return { mode: 'private' }
}

/**
 * The member list a new binding starts with. It is private to the member who
 * connected it unless it is shared with the team. A draft stored before
 * #7212 may still name `members`, which starts private too.
 */
export function initialBindingAccess(input: {
  userId: string
  share?: BindingShare
  now?: Date
}): BindingAccess {
  return {
    memberAllowList: input.share?.mode === 'team' ? ['*'] : [input.userId],
    ownerUserId: input.userId,
    updatedAt: input.now ?? new Date(),
    updatedBy: input.userId,
  }
}

/** The `share` a bind or start-oauth request names in its JSON body, as a field to store. */
export async function requestedBindingShare(
  c: Context<{ Variables: TeamAuthVariables }>,
): Promise<{ share?: BindingShare }> {
  const body: unknown = await c.req.json().catch(() => ({}))
  const parsed = z.object({ share: bindingShareSchema.optional() }).safeParse(body)

  if (!parsed.success) throw new AppError(400, 'invalid_share', 'share is not a valid choice')

  return parsed.data.share ? { share: bindingShareOf(parsed.data.share, c) } : {}
}

/** Whether the body of a start-oauth request explicitly consents to a write-enabled binding. */
export async function requestedWriteConsent(
  c: Context<{ Variables: TeamAuthVariables }>,
): Promise<boolean> {
  const body = (await c.req.json().catch(() => null)) as { writeConsent?: unknown } | null

  return body?.writeConsent === true
}

/** The access for a binding this request connects, from the body's optional `share`. */
export async function newBindingAccess(
  c: Context<{ Variables: TeamAuthVariables }>,
  options: { now?: Date } = {},
): Promise<BindingAccess> {
  return initialBindingAccess({
    userId: c.get('userId'),
    ...(await requestedBindingShare(c)),
    ...options,
  })
}
