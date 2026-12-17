import { ObjectId } from 'mongodb'

import { canSeeBinding } from '@/lib/byos/access'
import { findCanvaIntegration } from '@/lib/byos/canva'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { canRequestUseBinding } from '@/middleware/auth/binding-access'

import type { TeamAuthVariables } from '@/middleware/auth/types'
import type { BindingAccess, CanvaIntegrationBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

export type CanvaIntegrationVariables = TeamAuthVariables & {
  canvaIntegrationId: string
  canvaIntegrationLabel: string
  canvaAccess?: BindingAccess
  /** The binding used for server-side requests through Composio. */
  canvaBinding: CanvaIntegrationBinding
}

export function requireCanvaIntegration(): MiddlewareHandler<{
  Variables: CanvaIntegrationVariables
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
    const binding = await findCanvaIntegration(teamId, new ObjectId(param))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'canva_integration_not_bound',
        `Canva integration ${param} is not bound to this team`,
      )
    }
    c.set('canvaIntegrationId', param)
    c.set('canvaIntegrationLabel', binding.label)
    c.set('canvaAccess', binding.access)
    c.set('canvaBinding', binding)
    await next()
  }
}

export function requireCanvaMemberAccess(): MiddlewareHandler<{
  Variables: CanvaIntegrationVariables
}> {
  return async (c, next) => {
    const access = c.get('canvaAccess')
    // Like Trello, a Canva binding without a list is closed, not team-wide.
    const closed = { updatedAt: new Date(0), updatedBy: '', ...access }

    if (!canRequestUseBinding(c, { ...closed, memberAllowList: access?.memberAllowList ?? [] })) {
      throw new AppError(
        403,
        'canva_integration_access_denied',
        'You are not allowed to use this Canva integration binding',
      )
    }
    await next()
  }
}
