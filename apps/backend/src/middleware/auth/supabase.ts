import { ObjectId } from 'mongodb'

import { canSeeBinding } from '@/lib/byos/access'
import { findSupabaseIntegration } from '@/lib/byos/supabase'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { canRequestUseBinding } from '@/middleware/auth/binding-access'

import type { TeamAuthVariables } from '@/middleware/auth/types'
import type { BindingAccess, SupabaseIntegrationBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

export type SupabaseIntegrationVariables = TeamAuthVariables & {
  supabaseIntegrationId: string
  supabaseIntegrationLabel: string
  supabaseAccess?: BindingAccess
  /** The binding used for server-side requests through Composio. */
  supabaseBinding: SupabaseIntegrationBinding
}

export function requireSupabaseIntegration(): MiddlewareHandler<{
  Variables: SupabaseIntegrationVariables
}> {
  return async (c, next) => {
    const param = c.req.param('integrationId')

    if (!param || !/^[a-f0-9]{24}$/i.test(param)) {
      throw new AppError(
        400,
        'invalid_integration_id',
        'integrationId must be a 24-character hex ObjectId',
      )
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = await findSupabaseIntegration(teamId, new ObjectId(param))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'supabase_integration_not_bound',
        `Supabase integration ${param} is not bound to this team`,
      )
    }
    c.set('supabaseIntegrationId', param)
    c.set('supabaseIntegrationLabel', binding.label)
    c.set('supabaseAccess', binding.access)
    c.set('supabaseBinding', binding)
    await next()
  }
}

export function requireSupabaseMemberAccess(): MiddlewareHandler<{
  Variables: SupabaseIntegrationVariables
}> {
  return async (c, next) => {
    const access = c.get('supabaseAccess')
    // Like Trello, a Supabase binding without a list is closed, not team-wide.
    const closed = { updatedAt: new Date(0), updatedBy: '', ...access }

    if (!canRequestUseBinding(c, { ...closed, memberAllowList: access?.memberAllowList ?? [] })) {
      throw new AppError(
        403,
        'supabase_integration_access_denied',
        'You are not allowed to use this Supabase integration binding',
      )
    }
    await next()
  }
}
