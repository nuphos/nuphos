import { ObjectId } from 'mongodb'

import {
  accessView,
  bindingAccessUpdateSchema,
  canEditAccess,
  canSeeBinding,
  normalizeAccessInput,
} from '@/lib/byos/access'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { logEvent } from '@/lib/observability'
import { zv } from '@/lib/validate'
import { teamByosBindings } from '@/models'

import type { TeamAuthVariables } from '@/middleware/auth/types'
import type { BindingAccess, TeamByosBindings } from '@/models'
import type { Router, RouteIdUnder } from '@/routes/registry/router'
import type { RoutePath } from '@/routes/registry/types'
import type { Context, Hono } from 'hono'
import type { z } from 'zod'

/** The team document arrays whose bindings carry an `id` and a member list. */
export type BindingCollection = {
  [K in keyof TeamByosBindings]-?: NonNullable<TeamByosBindings[K]> extends readonly {
    id: ObjectId
    access?: BindingAccess
  }[]
    ? K
    : never
}[keyof TeamByosBindings]

type BindingRef = { id: ObjectId | string; access?: BindingAccess }

/** The team route variables every scoped router carries. */
const teamOf = (c: Context) => c as unknown as Context<{ Variables: TeamAuthVariables }>

type AccessInput = {
  in: { json: z.input<typeof bindingAccessUpdateSchema> }
  out: { json: z.output<typeof bindingAccessUpdateSchema> }
}

type BindingOf<V extends TeamAuthVariables> = (
  c: Context<{ Variables: V }>,
) => BindingRef | Promise<BindingRef>

const showAccess =
  <V extends TeamAuthVariables>(bindingOf: BindingOf<V>) =>
  async (c: Context<{ Variables: V }>) => {
    const { access } = await bindingOf(c)
    const team = teamOf(c)

    if (!canSeeBinding(access, team.get('userId'))) {
      throw new AppError(403, 'forbidden', "Only its owner can see a member's personal binding")
    }

    return c.json(accessView(access))
  }

const saveAccess =
  <V extends TeamAuthVariables>(collection: BindingCollection, bindingOf: BindingOf<V>) =>
  async (c: Context<{ Variables: V }, string, AccessInput>) => {
    const { id, access: current } = await bindingOf(c)
    const team = teamOf(c)
    const userId = team.get('userId')

    if (!canEditAccess(current, userId)) {
      throw new AppError(
        403,
        'binding_private',
        'Only the member who connected this binding can switch it between personal and shared',
      )
    }
    const input = c.req.valid('json')
    const shared = input.memberAllowList.includes('*')

    if (!shared && input.memberAllowList.some((member) => member !== userId)) {
      logEvent('warn', 'byos.binding.access_members_refused', {
        teamId: team.get('teamId'),
        userId,
      })
      throw new AppError(
        400,
        'binding_members_retired',
        'A binding can be private or shared with the whole team. Choose one of those; sharing with chosen members is no longer available.',
      )
    }
    const access = normalizeAccessInput(
      { memberAllowList: shared ? ['*'] : [userId] },
      userId,
      new Date(),
      userId,
    )
    const teamId = parseObjectId(team.get('teamId'), 'teamId')
    const bindingId = typeof id === 'string' ? new ObjectId(id) : id
    // Saved only over the list this edit was allowed against, so a stale edit
    // can't undo a change made since, such as its owner making it private.
    const result = await teamByosBindings().updateOne(
      {
        _id: teamId,
        [collection]: {
          $elemMatch: { id: bindingId, 'access.updatedAt': current?.updatedAt ?? null },
        },
      },
      { $set: { [`${collection}.$.access`]: access, updatedAt: access.updatedAt } },
    )

    if (result.matchedCount > 0) return c.json(accessView(access))
    if (await teamByosBindings().countDocuments({ _id: teamId, [`${collection}.id`]: bindingId })) {
      throw new AppError(
        409,
        'binding_access_changed',
        'Who may use this binding changed while this was being saved. Reload and try again.',
      )
    }
    throw new AppError(404, 'binding_not_found', 'This binding was disconnected')
  }

/**
 * GET/PUT of a binding's type: its owner's personal one, or shared with the
 * team. Everyone sees a shared binding's type, only its owner a personal
 * one's, and only the member who connected it may switch it either way.
 * Register it before the binding's member gate, so its owner can switch it
 * while off an older list.
 */
export function handleBindingAccess<P extends RoutePath, V extends TeamAuthVariables>(
  router: Router<P, { Variables: V }>,
  ids: { get: RouteIdUnder<P>; put: RouteIdUnder<P> },
  collection: BindingCollection,
  bindingOf: BindingOf<V>,
): void {
  router.handle(ids.get, showAccess(bindingOf))
  router.handle(ids.put, zv('json', bindingAccessUpdateSchema), saveAccess(collection, bindingOf))
}

/** `handleBindingAccess` for the areas that still register on a Hono app. */
export function registerBindingAccessRoutes<V extends TeamAuthVariables>(
  scoped: Hono<{ Variables: V }>,
  collection: BindingCollection,
  bindingOf: BindingOf<V>,
  path = '/access',
): void {
  scoped.get(path, showAccess(bindingOf))
  scoped.put(path, zv('json', bindingAccessUpdateSchema), saveAccess(collection, bindingOf))
}
