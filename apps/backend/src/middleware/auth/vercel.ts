import { ObjectId } from 'mongodb'

import { canSeeBinding } from '@/lib/byos/access'
import { findVercelIntegration } from '@/lib/byos/vercel'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { canRequestUseBinding } from '@/middleware/auth/binding-access'

import type { TeamAuthVariables } from '@/middleware/auth/types'
import type { BindingAccess, VercelIntegrationBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

export type VercelIntegrationVariables = TeamAuthVariables & {
  vercelIntegrationId: string
  vercelIntegrationLabel: string
  vercelAccess?: BindingAccess
  /** The binding used for server-side requests through Composio. */
  vercelBinding: VercelIntegrationBinding
}

export function requireVercelIntegration(): MiddlewareHandler<{
  Variables: VercelIntegrationVariables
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
    const binding = await findVercelIntegration(teamId, new ObjectId(param))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'vercel_integration_not_bound',
        `Vercel integration ${param} is not bound to this team`,
      )
    }
    c.set('vercelIntegrationId', param)
    c.set('vercelIntegrationLabel', binding.label)
    c.set('vercelAccess', binding.access)
    c.set('vercelBinding', binding)
    await next()
  }
}

export function requireVercelMemberAccess(): MiddlewareHandler<{
  Variables: VercelIntegrationVariables
}> {
  return async (c, next) => {
    const access = c.get('vercelAccess')
    // Like Trello, a Vercel binding without a list is closed, not team-wide.
    const closed = { updatedAt: new Date(0), updatedBy: '', ...access }

    if (!canRequestUseBinding(c, { ...closed, memberAllowList: access?.memberAllowList ?? [] })) {
      throw new AppError(
        403,
        'vercel_integration_access_denied',
        'You are not allowed to use this Vercel integration binding',
      )
    }
    await next()
  }
}
